/** Read-only Codex Desktop diagnosis. Never approve, register or print commands/identities. */
import { readFileSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve, isAbsolute } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createInterface } from 'node:readline';
import { run, runSync } from '../core/run-command.js';
import { assessBinding } from '../knowledge/codex-binding.js';

interface Hook {
  source?: string;
  sourcePath?: string;
  command?: string;
  async?: boolean;
  timeoutSec?: number;
  handlerType?: string;
  pluginId: string | null;
  eventName: string;
  matcher: string | null;
  enabled: boolean;
  trustStatus: string;
  error?: string;
}
// Compare against known commands, never evaluate text supplied by the repository or RPC.
const projectContract = [
  ['sessionStart', '^compact$', 'src/compression/recovery-hook.ts'],
  ['userPromptSubmit', null, 'src/tokens/codex-guard-hook.ts'],
  ['postToolUse', null, 'src/tokens/codex-guard-hook.ts'],
] as const;

export function inspectProjectHooks(hooks: Hook[], file: string, windows: boolean) {
  const project = hooks.filter((h) => h.source === 'project');
  const entries = projectContract.map(([event, matcher, script]) => {
    const matches = project.filter((h) => h.eventName === event);
    const hook = matches.length === 1 ? matches[0] : undefined;
    const expected = windows
      ? `powershell.exe -NoProfile -NonInteractive -Command "& node --import tsx (Join-Path (git rev-parse --show-toplevel) '${script}')"`
      : `node --import tsx "$(git rev-parse --show-toplevel)/${script}"`;
    const origin =
      hook?.pluginId === null &&
      typeof hook.sourcePath === 'string' &&
      isAbsolute(hook.sourcePath) &&
      resolve(hook.sourcePath) === file;
    const command = hook?.handlerType === 'command' && hook.command === expected;
    const options = hook?.async === false && hook.timeoutSec === 5 && hook.matcher === matcher;
    const trust =
      hook && ['trusted', 'untrusted', 'modified'].includes(hook.trustStatus)
        ? hook.trustStatus
        : 'unknown';
    return {
      event,
      count: matches.length,
      origin,
      command,
      options,
      enabled: hook?.enabled === true,
      failed: !!hook?.error,
      trust,
    };
  });
  const recognized =
    project.length === entries.length && entries.every((e) => e.origin && e.command && e.options);
  return {
    count: project.length,
    entries,
    recognized,
    trusted: recognized && entries.every((e) => e.enabled && !e.failed && e.trust === 'trusted'),
  };
}
const contract = [
  'sessionStart:startup|resume|clear',
  'sessionStart:compact',
  'preToolUse',
  'userPromptSubmit',
  'sessionEnd',
  'subagentStop',
].sort();

export function inspectHooks(hooks: Hook[]) {
  const entries = hooks
    .filter((h) => h.pluginId === 'engram@engram')
    .map((h) => ({
      event: h.eventName === 'sessionStart' ? h.eventName + ':' + h.matcher : h.eventName,
      enabled: h.enabled === true,
      trust: h.trustStatus,
      failed: !!h.error,
    }));
  const names = entries.map((e) => e.event).sort();
  const recognized = names.length === contract.length && contract.every((n, i) => n === names[i]);
  return {
    entries,
    recognized,
    trusted: recognized && entries.every((h) => h.enabled && !h.failed && h.trust === 'trusted'),
  };
}

export function markerStatus(config: string, exists = existsSync) {
  const prefix = '# engram-windows-hook-command-v1: ';
  const lines = config.split(/\r?\n/);
  const index = lines.findIndex((l) => l.startsWith(prefix));
  if (index < 0) return 'missing';
  if (index !== 0) return 'not-first-line';
  try {
    const bin = JSON.parse(lines[0].slice(prefix.length));
    return typeof bin === 'string' &&
      isAbsolute(bin) &&
      bin.toLowerCase().endsWith('.exe') &&
      exists(bin)
      ? 'present'
      : 'invalid';
  } catch {
    return 'invalid';
  }
}

async function hookList(binary: string) {
  const proc = run(binary, ['app-server'], { timeout: 20000 });
  proc.stderr?.resume();
  const input = proc.stdin!,
    output = createInterface({ input: proc.stdout! });
  const send = (payload: unknown) => input.write(JSON.stringify(payload) + '\n');
  const failures = new Promise<never>((_, reject) => {
    proc.on('error', reject);
    input.on('error', reject);
  });
  async function read() {
    send({
      id: 1,
      method: 'initialize',
      params: {
        clientInfo: { name: 'gv_hooks_readonly_audit', version: '1' },
        capabilities: { experimentalApi: true },
      },
    });
    for await (const line of output) {
      const response = JSON.parse(line);
      if (response.error) throw Error('Codex RPC failed');
      if (response.id === 1) {
        send({ method: 'initialized' });
        send({ id: 2, method: 'hooks/list', params: { cwds: [process.cwd()] } });
      } else if (response.id === 2) {
        const groups = response.result?.data;
        if (
          !Array.isArray(groups) ||
          groups.length !== 1 ||
          resolve(groups[0].cwd) !== process.cwd() ||
          !Array.isArray(groups[0].hooks) ||
          groups[0].errors?.length
        )
          throw Error('Unexpected hooks inventory');
        return groups[0].hooks as Hook[];
      }
    }
    throw Error('No hooks/list response');
  }
  try {
    return await Promise.race([failures, read()]);
  } finally {
    output.close();
    input.end();
    proc.kill();
  }
}

async function main() {
  const binary = process.env.CODEX_APP_RUNTIME_CLI_PATH;
  if (!binary || !isAbsolute(binary))
    throw Error('Run from Codex Desktop with its runtime available');
  const rows = await hookList(binary);
  if (process.argv.includes('--project')) {
    const hooks = inspectProjectHooks(
      rows,
      resolve('.codex/hooks.json'),
      process.platform === 'win32',
    );
    console.log(JSON.stringify({ scope: 'desktop-project-hooks', hooks }, null, 2));
    if (!hooks.trusted) process.exitCode = 2;
    return;
  }
  const hooks = inspectHooks(rows);
  const marker =
    process.platform === 'win32'
      ? markerStatus(
          readFileSync(
            join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'config.toml'),
            'utf8',
          ),
        )
      : 'not-applicable';
  const id = process.env.CODEX_SESSION_ID || process.env.CODEX_THREAD_ID;
  const result = id
    ? runSync('engram', ['hook', 'codex-resolve'], {
        input: JSON.stringify({ session_id: id, cwd: process.cwd() }),
        env: { ENGRAM_HOOK_OUTPUT: 'json' },
        timeout: 5000,
      })
    : null;
  const bound = result ? assessBinding(result.status, result.stdout, id) : null;
  console.log(
    JSON.stringify(
      { scope: 'desktop-engram-hooks', hooks, windowsPromptMarker: marker, bound },
      null,
      2,
    ),
  );
  if (!hooks.trusted || !bound || !['present', 'not-applicable'].includes(marker))
    process.exitCode = 2;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
