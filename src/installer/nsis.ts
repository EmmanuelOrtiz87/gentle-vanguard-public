import { isAbsolute, join, relative } from 'node:path';
import { existsSync } from 'node:fs';
import { runSync } from '../core/run-command.js';

/** NSIS may install only Bin/makensis.exe. Never probe the current directory. */
export function findMakensis(
  env: NodeJS.ProcessEnv = process.env,
  probe = (exe: string) =>
    existsSync(exe) ? runSync(exe, ['/VERSION'], { timeout: 10_000 }) : null,
): string | null {
  const dirs = (env.PATH ?? env.Path ?? '').split(';').map((d) => d.replace(/^"|"$/g, ''));
  for (const root of [env['ProgramFiles(x86)'], env.ProgramFiles]) {
    if (root) dirs.push(join(root, 'NSIS'), join(root, 'NSIS', 'Bin'));
  }
  for (const dir of new Set(dirs.filter(isAbsolute))) {
    if (!relative(process.cwd(), dir)) continue;
    const candidate = join(dir, 'makensis.exe');
    const result = probe(candidate);
    if (result?.status === 0 && /^v?(?:[3-9]|\d{2,})\./i.test(result.stdout.trim()))
      return candidate;
  }
  return null;
}
