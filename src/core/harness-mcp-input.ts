import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { containedPath } from './contained-path.js';
import { samePath } from './path-identity.js';
import { GV_SURFACE, isEditable, type HarnessTree } from './harness-surface.js';
import type { JudgeSpec } from '../eval/harness-judge.js';

export const domainSchema = z
  .string()
  .max(64)
  .regex(/^(?!.*--)(?!.*-$)[a-z0-9][a-z0-9-]*$/);
export const roundsSchema = z.number().int().min(1).max(4);
const list = z.array(z.string().min(1).max(1024)).min(1).max(64).optional();
const checks = z
  .object({ mustContain: list, mustNotContain: list, mustMatchAny: list })
  .strict()
  .refine((value) => Object.keys(value).length > 0)
  .optional();
const judgeSchema = z
  .object({ invariante: checks, dominio: checks, base: checks, composicion: checks })
  .strict()
  .refine((value) => Object.keys(value).length > 0);

interface Input {
  domain: string;
  k?: number;
  proposal_a?: string;
  proposal_b?: string;
  propose_auto?: boolean;
  substrate?: 'codex' | 'ollama';
  judge_file?: string;
}

function checkedInput(root: string, relative: string, kind: 'file' | 'directory'): string {
  const parts = relative.replaceAll('\\', '/').split('/');
  if (
    parts.some(
      (part, i) =>
        (part.startsWith('.') && !(i === 0 && part === '.runtime')) ||
        /^(apps|node_modules)$/i.test(part),
    )
  )
    throw new Error('Ruta de entrada fuera de alcance');
  return containedPath(root, relative, kind);
}

/** Only materialize validated editable files, never the entire source directory. */
function readProposal(dir: string): HarnessTree {
  const paths: Array<[string, string]> = [];
  let bytes = 0;
  let entries = 0;
  function visit(current: string, prefix: string) {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const rel = prefix + entry.name;
      if (
        ++entries > 512 ||
        entry.name.startsWith('.') ||
        entry.name === 'node_modules' ||
        rel.includes('\\') ||
        rel.split('/').length > 16
      )
        throw new Error('Estructura de propuesta no admitida');
      const absolute = containedPath(dir, rel, entry.isDirectory() ? 'directory' : 'file');
      if (entry.isDirectory()) visit(absolute, rel + '/');
      else {
        if (!entry.isFile() || !isEditable(GV_SURFACE, rel))
          throw new Error('Archivo fuera de la superficie editable');
        bytes += statSync(absolute).size;
        if (bytes > 2_000_000) throw new Error('Propuesta demasiado grande');
        paths.push([rel, absolute]);
      }
    }
  }
  visit(dir, '');
  if (!paths.length) throw new Error('Propuesta vacía');
  return Object.fromEntries(paths.map(([rel, absolute]) => [rel, readFileSync(absolute, 'utf8')]));
}

/** Run before reading the base, resolving executables, creating output or invoking models. */
export function prepareHarnessInput(
  root: string,
  input: Input,
  quotaAllowed = process.env.GV_HARNESS_ALLOW_CODEX === '1',
): { taskId: string; output: string; edits?: [HarnessTree, HarnessTree]; judge?: JudgeSpec } {
  domainSchema.parse(input.domain);
  roundsSchema.parse(input.k ?? 1);
  if (input.substrate === 'codex' && !quotaAllowed)
    throw new Error('Codex requiere permiso de cuota en el entorno del servidor');
  const output = containedPath(root, '.runtime/harness-loop', 'directory');
  const taskId = `${input.domain}-${input.k ?? 1}-${randomUUID()}`;
  const snapshot = containedPath(
    root,
    `.runtime/harness-experience/${input.domain}/harnesses/${taskId}`,
    'directory',
  );
  if (existsSync(snapshot)) throw new Error('La ruta del snapshot ya está ocupada');
  containedPath(root, 'config/harness-doctor-allowlist.json', 'file');
  const { proposal_a: a, proposal_b: b } = input;
  let edits: [HarnessTree, HarnessTree] | undefined;
  if (input.propose_auto) {
    if (a !== undefined || b !== undefined)
      throw new Error('El modo automático no admite directorios');
  } else {
    if (!a || !b) throw new Error('Indicá dos propuestas o activá el modo automático');
    const first = checkedInput(root, a, 'directory');
    const second = checkedInput(root, b, 'directory');
    if (samePath(first, second)) throw new Error('Las propuestas deben ser distintas');
    edits = [readProposal(first), readProposal(second)];
  }
  let judge: JudgeSpec | undefined;
  if (input.judge_file !== undefined) {
    if (!input.judge_file.endsWith('.json')) throw new Error('Se requiere un juez JSON');
    const path = checkedInput(root, input.judge_file, 'file');
    if (statSync(path).size > 256_000) throw new Error('Juez demasiado grande');
    judge = judgeSchema.parse(JSON.parse(readFileSync(path, 'utf8')));
  }
  return { taskId, output, edits, judge };
}
