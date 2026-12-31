import { existsSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';

// Known npm and Corepack installations. Never interpret a shim's contents.
const NODE_ENTRIES = new Map([
  ['npm', ['npm/bin/npm-cli.js', 'corepack/dist/npm.js']],
  ['npx', ['npm/bin/npx-cli.js', 'corepack/dist/npx.js']],
  ['pnpm', ['pnpm/bin/pnpm.cjs', 'corepack/dist/pnpm.js']],
  ['pnpx', ['pnpm/bin/pnpx.cjs', 'corepack/dist/pnpx.js']],
  ['corepack', ['corepack/dist/corepack.js']],
]);

function resolveCommand(command: string, cwd: string, env: NodeJS.ProcessEnv): string {
  if (/[\\/]/.test(command)) return resolve(cwd, command);
  const extensions = /\.[^.]+$/.test(command)
    ? ['']
    : (env.PATHEXT ?? process.env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean);
  for (const dir of (env.PATH ?? env.Path ?? process.env.PATH ?? '').split(';').filter(Boolean)) {
    for (const ext of extensions) {
      const candidate = resolve(cwd, dir, command + ext);
      if (existsSync(candidate)) return candidate;
    }
  }
  return command;
}

/** Prepare argv for both runners. Only validated legacy batch files need cmd.exe. */
export function planCommand(
  command: string,
  args: string[],
  cwd = process.cwd(),
  env: NodeJS.ProcessEnv = {},
) {
  const direct = {
    command,
    args,
    shell: false,
    windowsHide: true,
    windowsVerbatimArguments: false,
  };
  if (process.platform !== 'win32') return direct;
  const resolved = resolveCommand(command, cwd, env);
  if (!/\.(cmd|bat)$/i.test(resolved)) return direct;

  const dir = dirname(resolved);
  const tool = basename(resolved)
    .replace(/\.cmd$/i, '')
    .toLowerCase();
  const modules = basename(dir).toLowerCase() === '.bin' ? dirname(dir) : join(dir, 'node_modules');
  for (const entry of NODE_ENTRIES.get(tool) ?? []) {
    const script = join(modules, entry);
    if (existsSync(script))
      return { ...direct, command: process.execPath, args: [script, ...args] };
  }

  // /s strips the outer quotes. No expansion, delimiters or control characters
  // may reach this boundary, including in the path returned by PATH lookup.
  const tokens = [resolved, ...args];
  if (tokens.some((token) => typeof token !== 'string' || /[&|<>^%!"()]|\p{Cc}/u.test(token))) {
    throw new Error('Unsafe Windows batch invocation refused');
  }
  const line = tokens
    .map((value) => (!value || /\s/.test(value) ? '"' + value + '"' : value))
    .join(' ');
  return {
    ...direct,
    command: process.env.ComSpec || 'cmd.exe',
    args: ['/d', '/s', '/v:off', '/c', '"' + line + '"'],
    windowsVerbatimArguments: true,
  };
}
