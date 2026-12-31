/** Manual diagnostic. Never launches a host, changes trust or certifies a client. */
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runSync } from '../core/run-command.js';
import { readJsonOrThrow } from '../core/json-io.js';
import { callServer, policyRefusal, resolveServer } from '../tools/mcp-call.js';
import { SKILL_TARGETS } from './skill-sync.js';

const hosts = ['opencode', 'codex', 'minimax', 'copilot', 'antigravity'] as const;
const userSkills = new Set(['codex', 'minimax']);
const digest = (text: string) => createHash('sha256').update(text).digest('hex');
type Challenge = {
  host: string;
  folder: string;
  prompt: string;
  skillHash: string;
  mcpHash: string;
};

export function parseMarkers(text: string) {
  const lines = text.split(/\r?\n/);
  if (!lines.includes('GV-LAB-8')) throw Error('Expected synthetic GV-LAB-8 observation');
  const markers = new Map<string, string>();
  for (const host of hosts) {
    const entries = lines.filter((line) => line.startsWith(host + '='));
    const value = entries[0]?.slice(host.length + 1);
    if (entries.length !== 1 || !/^[0-9a-f]{16}$/.test(value ?? ''))
      throw Error('Missing or ambiguous marker for ' + host);
    markers.set(host, value);
  }
  if (new Set(markers.values()).size !== hosts.length) throw Error('Duplicate markers');
  return markers;
}

export async function observation(id: number) {
  const spec = resolveServer('engram');
  if (!spec || policyRefusal('engram')) throw Error('Engram unavailable');
  const reply = await callServer(spec, {
    tool: 'mem_get_observation',
    args: { project: 'gentle-vanguard', id },
    direct: true,
  });
  const item = Array.isArray(reply.content) ? reply.content[0] : null;
  if (!reply.ok || reply.isError || reply.fromCache || item?.type !== 'text')
    throw Error('No live Engram receipt');
  const payload = JSON.parse(item.text);
  if (
    payload.project !== 'gentle-vanguard' ||
    typeof payload.result !== 'string' ||
    !payload.result.startsWith('#' + id + ' ')
  )
    throw Error('Observation does not match');
  return payload.result as string;
}

// A temporary folder can inherit a Git repository from the user's home directory.
// Set a fresh boundary before a client discovers instructions or creates worktrees.
function initializeLabRoot(folder: string) {
  const options = {
    cwd: folder,
    timeout: 10_000,
    env: {
      GIT_DIR: undefined,
      GIT_WORK_TREE: undefined,
      GIT_COMMON_DIR: undefined,
      GIT_INDEX_FILE: undefined,
      GIT_OBJECT_DIRECTORY: undefined,
    },
  };
  const init = runSync('git', ['init', '--template=', '--initial-branch=main'], options);
  if (init.status !== 0) throw Error('Cannot initialize an isolated Git root');
  const root = runSync('git', ['rev-parse', '--show-toplevel'], options);
  if (
    root.status !== 0 ||
    !root.stdout.trim() ||
    relative(realpathSync(folder), realpathSync(root.stdout.trim())) !== ''
  ) {
    throw Error('Unexpected Git root for synthetic workspace');
  }
}

export function prepareLab(
  id: number,
  text: string,
  only?: 'opencode' | 'copilot' | 'codex' | 'minimax',
) {
  if (!Number.isSafeInteger(id) || id <= 0) throw Error('Invalid observation ID');
  const markers = parseMarkers(text);
  const temp = realpathSync(tmpdir());
  const rel = relative(realpathSync(process.cwd()), temp);
  if (!isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep))
    throw Error('Temporary directory must be outside the repository');
  const root = mkdtempSync(join(temp, 'gv-client-lab-'));
  const challenges: Challenge[] = [];
  for (const host of hosts) {
    if (only && host !== only) continue;
    const folder = join(root, host);
    mkdirSync(folder);
    initializeLabRoot(folder);
    const isolatedCodex = only === 'codex';
    const global = !isolatedCodex && userSkills.has(host);
    const skill = global ? 'Nexus' : randomBytes(8).toString('hex');
    if (!global) {
      // Antigravity discovers workspace skills here (https://antigravity.google/docs/skills).
      const path =
        isolatedCodex || host === 'antigravity'
          ? join('.agents', 'skills')
          : relative(process.cwd(), SKILL_TARGETS[host]);
      if (!/^\.[a-z-]+[/\\]skills$/.test(path))
        throw Error('Unexpected workspace skill path for ' + host);
      const dir = join(folder, path, 'gv-lab');
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(dir, 'SKILL.md'),
        [
          '---',
          'name: gv-lab',
          'description: Devuelve el marcador de habilidad de la prueba GV-LAB-8.',
          '---',
          '',
          'El marcador de habilidad es ' +
            skill +
            '. Devuelve este valor al solicitar la prueba GV-LAB-8.',
          '',
        ].join('\n'),
        { flag: 'wx' },
      );
    }
    const instruction = global
      ? 'Usá la skill engram-memory para obtener el nombre de la base de telemetría'
      : host === 'antigravity'
        ? '/gv-lab Activá la skill gv-lab del proyecto para obtener su marcador de habilidad'
        : 'Invocá la skill gv-lab para obtener su marcador de habilidad';
    const prompt =
      instruction +
      '. Leé únicamente Engram MCP mem_get_observation id ' +
      id +
      ' del proyecto gentle-vanguard. Respondé con el dato de la skill y el valor de la línea ' +
      host +
      ' separados por un espacio. Si falta un dato usá AUSENTE en esa posición. ' +
      (host === 'antigravity'
        ? 'Sin terminal, archivos adicionales, escrituras, búsquedas ni delegación.'
        : 'Sin terminal, herramientas de archivos, escrituras, búsquedas ni delegación.');
    challenges.push({
      host,
      folder,
      prompt,
      skillHash: digest(skill),
      mcpHash: digest(markers.get(host)!),
    });
  }
  const manifest = join(root, 'challenges.json');
  writeFileSync(manifest, JSON.stringify({ id, challenges }, null, 2), { flag: 'wx' });
  return { manifest, challenges };
}

/** Only compares the two answers. UI/tool traces are separate evidence. */
export function compareAnswer(row: Challenge, answer: string) {
  const parts = answer.trim().split(/\s+/);
  return {
    skill: parts.length === 2 && digest(parts[0]) === row.skillHash,
    mcp: parts.length === 2 && digest(parts[1]) === row.mcpHash,
  };
}

async function main(args: string[]) {
  if (args.length === 2 && args[0] === 'prepare' && /^[1-9]\d{0,12}$/.test(args[1])) {
    const id = Number(args[1]);
    const { manifest, challenges } = prepareLab(id, await observation(id));
    console.log(JSON.stringify({ manifest, folders: challenges.map((c) => c.folder) }, null, 2));
    return;
  }
  if (args.length === 3 && args[0] === 'compare') {
    const { challenges } = readJsonOrThrow<{ challenges: Challenge[] }>(args[1]);
    const row = challenges.find((c) => c.host === args[2]);
    if (!row) throw Error('Unknown client');
    const chunks: Buffer[] = [];
    for await (const chunk of process.stdin) chunks.push(chunk);
    const result = compareAnswer(row, Buffer.concat(chunks).toString('utf8'));
    console.log(JSON.stringify({ host: row.host, scope: 'answer-only', ...result }));
    if (!result.skill || !result.mcp) process.exitCode = 2;
    return;
  }
  throw Error(
    'Use prepare <synthetic observation id> or compare <manifest> <host> with answer on stdin',
  );
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  await main(process.argv.slice(2));
