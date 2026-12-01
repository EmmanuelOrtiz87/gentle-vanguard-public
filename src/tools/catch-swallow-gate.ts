#!/usr/bin/env node
/**
 * catch-swallow-gate.ts — Ratchet contra catch silenciosos (2026-11-30, slice B2).
 *
 * Norma: `rules/NORM-ERROR-POLICY-001-politica-de-errores.md`.
 *
 * Silencioso = cuerpo del catch SIN sentencia y SIN comentario, p. ej.
 * `catch (e) { }` o el mismo catch sin binding y con llaves vacías.
 * Un catch con comentario documenta la ignorancia deliberada y no cuenta: la
 * norma exige DECIR por qué se ignora; este gate castiga el silencio total.
 * Nota de alcance: el scanner es textual — una mención del patrón dentro de un
 * string (una descripción, un README .ts) también cuenta; solo este archivo se
 * excluye a sí mismo porque su cabecera es la definición.
 *
 * Caso medido que originó la norma: `quick-start` invocaba un módulo por una
 * ruta que no existía y un catch vacío se lo tragaba — el flujo seguía "verde"
 * sin ejecutar la limpieza.
 *
 * Baseline versionado `.catch-swallow-baseline.txt`: total + conteo por
 * archivo. El gate falla si el total SUBE o si un archivo supera su marca
 * (mover el silencio a otro archivo no es reducirlo).
 *
 * Uso:
 *   npx tsx src/tools/catch-swallow-gate.ts                  # gate
 *   npx tsx src/tools/catch-swallow-gate.ts --update-baseline
 */

import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = process.cwd();
const BASELINE = join(ROOT, '.catch-swallow-baseline.txt');

/**
 * Escáner determinista, sin regex sobre el fuente completo: la versión previa
 * usaba `catch\s*(?:...)?\s*\{\s*\}` y el linter (security/detect-unsafe-regex)
 * la marcó como backtracking ambiguo — con razón, hay dos `\s*` alrededor de
 * un grupo opcional. Acá se camina el texto y se busca el mismo contrato:
 * `catch` + whitespace + parens opcionales + whitespace + `{` cuyo interior
 * (hasta la primera `}`) es SOLO whitespace.
 */
function skipWhitespace(text: string, from: number): number {
  let i = from;
  while (i < text.length && /\s/.test(text[i])) i += 1;
  return i;
}

/** Líneas de los catch silenciosos de un fuente (1-based). */
export function scanSource(text: string): number[] {
  const lines: number[] = [];
  let from = 0;
  for (;;) {
    const at = text.indexOf('catch', from);
    if (at === -1) break;
    from = at + 'catch'.length;
    let cursor = skipWhitespace(text, from);
    if (text[cursor] === '(') {
      const closeParen = text.indexOf(')', cursor + 1);
      if (closeParen === -1) continue;
      cursor = skipWhitespace(text, closeParen + 1);
    }
    if (text[cursor] !== '{') continue;
    const closeBrace = text.indexOf('}', cursor + 1);
    if (closeBrace === -1) continue;
    if (text.slice(cursor + 1, closeBrace).trim() !== '') continue;
    lines.push(text.slice(0, at).split('\n').length);
    from = closeBrace + 1;
  }
  return lines;
}

function listTsFiles(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
      listTsFiles(full, out);
    } else if (entry.isFile() && extname(entry.name) === '.ts' && !entry.name.endsWith('.d.ts')) {
      out.push(full);
    }
  }
  return out;
}

/** Conteo por archivo relativo (slash) de catch silenciosos en src/. */
export function countSilentCatches(root: string = ROOT): Map<string, number> {
  const counts = new Map<string, number>();
  for (const file of listTsFiles(join(root, 'src'))) {
    // La cabecera de este gate cita los patrones como texto: no es silencio.
    const rel = file.slice(root.length + 1).replace(/\\/g, '/');
    if (rel === 'src/tools/catch-swallow-gate.ts') continue;
    const hits = scanSource(readFileSync(file, 'utf-8'));
    if (hits.length === 0) continue;
    counts.set(rel, hits.length);
  }
  return counts;
}

export interface SwallowBaseline {
  total: number;
  files: Record<string, number>;
}

export interface SwallowReport {
  ok: boolean;
  total: number;
  baseTotal: number;
  regressions: Array<{ file: string; current: number; baseline: number }>;
  shrinks: Array<{ file: string; current: number; baseline: number }>;
}

export function compareWithBaseline(
  current: Map<string, number>,
  baseline: SwallowBaseline,
): SwallowReport {
  const total = [...current.values()].reduce((sum, n) => sum + n, 0);
  const regressions: SwallowReport['regressions'] = [];
  const shrinks: SwallowReport['shrinks'] = [];
  for (const [file, count] of current) {
    const base = baseline.files[file] ?? 0;
    if (count > base) regressions.push({ file, current: count, baseline: base });
    else if (count < base) shrinks.push({ file, current: count, baseline: base });
  }
  for (const [file, base] of Object.entries(baseline.files)) {
    if (!current.has(file)) shrinks.push({ file, current: 0, baseline: base });
  }
  return {
    ok: total <= baseline.total && regressions.length === 0,
    total,
    baseTotal: baseline.total,
    regressions,
    shrinks,
  };
}

export function parseBaseline(text: string): SwallowBaseline | null {
  const files: Record<string, number> = {};
  let total: number | null = null;
  for (const line of text.split(/\r?\n/)) {
    const totalMatch = /^total=(\d+)$/.exec(line.trim());
    if (totalMatch) total = Number(totalMatch[1]);
    const fileMatch = /^(.+\.ts)=(\d+)$/.exec(line.trim());
    if (fileMatch) files[fileMatch[1]] = Number(fileMatch[2]);
  }
  return total === null ? null : { total, files };
}

function readBaseline(): SwallowBaseline | null {
  if (!existsSync(BASELINE)) return null;
  return parseBaseline(readFileSync(BASELINE, 'utf-8'));
}

function writeBaseline(current: Map<string, number>): void {
  const total = [...current.values()].reduce((sum, n) => sum + n, 0);
  const lines = [
    '# Catch-swallow baseline (ratchet unidireccional — solo baja)',
    '# Regenerar: npx tsx src/tools/catch-swallow-gate.ts --update-baseline',
    '# Norma: rules/NORM-ERROR-POLICY-001-politica-de-errores.md',
    `generatedAt=${new Date().toISOString()}`,
    `total=${total}`,
    ...[...current.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([f, n]) => `${f}=${n}`),
  ];
  writeFileSync(BASELINE, lines.join('\n') + '\n');
}

function main(): void {
  const update = process.argv.includes('--update-baseline');
  const current = countSilentCatches();

  if (update) {
    writeBaseline(current);
    const total = [...current.values()].reduce((sum, n) => sum + n, 0);
    console.log(`[catch-swallow-gate] baseline fijado en ${total} catch silencioso(s)`);
    return;
  }

  const baseline = readBaseline();
  if (!baseline) {
    writeBaseline(current);
    const total = [...current.values()].reduce((sum, n) => sum + n, 0);
    console.log(`[catch-swallow-gate] sin baseline — marca inicial: ${total} (ratchet activo)`);
    return;
  }

  const report = compareWithBaseline(current, baseline);
  if (!report.ok) {
    console.error(
      `[catch-swallow-gate] BLOQUEADO: catch silencioso creció (${report.baseTotal} -> ${report.total})`,
    );
    for (const r of report.regressions) {
      console.error(`  ${r.file}: ${r.baseline} → ${r.current}`);
    }
    console.error(
      'Corrección: registrar el error (log/rethrow/refusal) o documentar por qué se ignora con un comentario. ' +
        'Nunca un catch vacío: rules/NORM-ERROR-POLICY-001-politica-de-errores.md',
    );
    process.exit(1);
  }

  if (report.shrinks.length > 0) {
    console.log(
      `[catch-swallow-gate] PASS: ${report.total} catch silencioso(s) (bajó desde ${report.baseTotal}). ` +
        'Podés fijar la marca: --update-baseline',
    );
    return;
  }
  console.log(
    `[catch-swallow-gate] PASS: ${report.total} catch silencioso(s) (sin cambios contra baseline)`,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
