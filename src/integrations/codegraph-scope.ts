import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readJsonOrThrow } from '../core/json-io.js';

const generatedRoots = ['.runtime/**', '.session/**', '.tmp/**'];

// CodeGraph 0.8 reads its own globs. Do not use **/ here: nested app paths are in scope.
export function provisionCodegraphScope(root: string): { changed: boolean; backup?: string } {
  const dir = join(root, '.codegraph');
  const file = join(dir, 'config.json');
  if (!existsSync(file)) return { changed: false };
  if (!lstatSync(dir).isDirectory() || !lstatSync(file).isFile()) {
    throw new Error('Expected a local CodeGraph directory and regular config file');
  }
  const original = readFileSync(file);
  const config = readJsonOrThrow<{ exclude?: unknown }>(file);
  if (
    !Array.isArray(config?.exclude) ||
    !config.exclude.every((item) => typeof item === 'string')
  ) {
    throw new Error('CodeGraph config requires an explicit string array for exclude');
  }
  const exclude = config.exclude;
  const missing = generatedRoots.filter((pattern) => !exclude.includes(pattern));
  if (!missing.length) return { changed: false };

  const backup = join(dir, 'scope-' + randomUUID() + '.bak');
  const pending = backup + '.tmp';
  const next = JSON.stringify({ ...config, exclude: [...exclude, ...missing] }, null, 2) + '\n';
  writeFileSync(backup, original, { flag: 'wx', mode: 0o600 });
  writeFileSync(pending, next, { flag: 'wx', mode: 0o600 });
  if (!readFileSync(backup).equals(original) || !readFileSync(file).equals(original)) {
    throw new Error('CodeGraph configuration changed during provisioning');
  }
  renameSync(pending, file);
  return { changed: true, backup };
}
