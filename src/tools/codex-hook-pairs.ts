/** Compare the repository's Windows PostToolUse launch with direct Node. Never run configuration text. */
import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import Database from 'better-sqlite3';
import { readJsonOrThrow } from '../core/json-io.js';
import { runNpxTsxSync, runSync } from '../core/run-command.js';

const command =
  "& node --import tsx (Join-Path (git rev-parse --show-toplevel) 'src/tokens/codex-guard-hook.ts')";
const wrapper = 'powershell.exe -NoProfile -NonInteractive -Command "' + command + '"';
type Mode = 'windows' | 'direct';
type Sample = { ms: number; message: string };

export function checkCommand(config: {
  hooks?: {
    PostToolUse?: { hooks?: { type: string; command_windows: string; timeout: number }[] }[];
  };
}) {
  const hooks = config.hooks?.PostToolUse?.flatMap((group) => group.hooks ?? []) ?? [];
  if (
    hooks.length !== 1 ||
    hooks[0].type !== 'command' ||
    hooks[0].command_windows !== wrapper ||
    hooks[0].timeout !== 5
  )
    throw Error('Unexpected Windows PostToolUse configuration');
}

export function compareLaunches(run: (mode: Mode) => Sample) {
  let expected: string | undefined;
  const pairs: { first: Mode; windows: number; direct: number; delta: number }[] = [];
  for (let i = 0; i < 5; i++) {
    const first: Mode = i % 2 ? 'direct' : 'windows';
    const order: Mode[] = [first, first === 'direct' ? 'windows' : 'direct'];
    const times = { windows: 0, direct: 0 };
    for (const mode of order) {
      const { ms, message } = run(mode);
      if (!Number.isFinite(ms) || ms <= 0 || ms > 5000) throw Error('Invalid duration or timeout');
      if (
        typeof message !== 'string' ||
        !message.includes('warning3M') ||
        !message.includes('3.000.000') ||
        (expected !== undefined && message !== expected)
      )
        throw Error('Missing or inconsistent synthetic notice');
      expected = message;
      times[mode] = ms;
    }
    pairs.push({ first, ...times, delta: times.windows - times.direct });
  }
  const stats = (field: 'windows' | 'direct' | 'delta') => {
    const values = pairs.map((pair) => pair[field]).sort((a, b) => a - b);
    return { min: values[0], median: values[2], max: values[4] };
  };
  return { pairs, windowsMs: stats('windows'), directMs: stats('direct'), deltaMs: stats('delta') };
}

function lab() {
  if (process.platform !== 'win32') throw Error('Windows only');
  checkCommand(readJsonOrThrow('.codex/hooks.json'));
  const git = runSync('git', ['rev-parse', '--absolute-git-dir']);
  if (git.status !== 0 || !git.stdout.trim()) throw Error('Git directory unavailable');
  const cwd = mkdtempSync(resolve('.runtime', 'codex-hook-pairs-'));
  const nested = join(cwd, 'nested folder');
  mkdirSync(nested);
  const tokens = join(cwd, 'src', 'tokens');
  mkdirSync(tokens, { recursive: true });
  mkdirSync(join(cwd, '.runtime'));
  const entry = join(tokens, 'codex-guard-hook.ts');
  copyFileSync('src/tokens/codex-guard-hook.ts', entry);
  writeFileSync(
    join(tokens, 'token-spike-guard.ts'),
    "export * from '../../../../src/tokens/token-spike-guard.js';\n",
  );
  const db = new Database(join(cwd, '.runtime', 'gentle-vanguard.db'));
  try {
    db.exec(
      'CREATE TABLE token_transactions(session_id TEXT,input_tokens INTEGER,output_tokens INTEGER,reasoning_tokens INTEGER,cache_read_tokens INTEGER,model TEXT,tenant_id TEXT)',
    );
    const insert = db.prepare(
      "INSERT INTO token_transactions VALUES(?,2999900,100,0,0,'codex','gentle-vanguard')",
    );
    for (let i = 0; i < 12; i++) insert.run('synthetic' + i);
  } finally {
    db.close();
  }
  const gitEnv = { GIT_DIR: git.stdout.trim(), GIT_WORK_TREE: cwd };
  function locate() {
    const top = runSync('git', ['rev-parse', '--show-toplevel'], {
      cwd: nested,
      env: gitEnv,
      timeout: 5000,
    });
    if (top.status !== 0 || resolve(top.stdout.trim()) !== cwd) throw Error('Lab root mismatch');
    return join(top.stdout.trim(), 'src', 'tokens', 'codex-guard-hook.ts');
  }
  locate();
  let index = 0;
  return (mode: Mode) => {
    const id = 'synthetic' + index++;
    const options = {
      cwd: nested,
      timeout: 5000,
      env: { ...gitEnv, CODEX_THREAD_ID: id, CODEX_SESSION_ID: id },
      input: JSON.stringify({ session_id: id, hook_event_name: 'PostToolUse' }),
    };
    const start = performance.now();
    const result =
      mode === 'windows'
        ? runSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], options)
        : runNpxTsxSync(locate(), [], options);
    const ms = performance.now() - start;
    if (
      result.status !== 0 ||
      result.error ||
      !existsSync(join(cwd, '.runtime', 'token-threads', id + '.warning3M'))
    )
      throw Error('Failed isolated ' + mode + ' notice, status ' + result.status);
    return { ms, message: JSON.parse(result.stdout).systemMessage as string };
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const run = lab();
  const warmup = run('windows');
  if (!warmup.message.includes('warning3M') || run('direct').message !== warmup.message)
    throw Error('Warmup failed');
  console.log(JSON.stringify(compareLaunches(run)));
}
