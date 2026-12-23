// Run with Node alone. The pnpm tree being removed must never supply this helper.
import { existsSync, lstatSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join, parse, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export function removeDependencies(location: string): void {
  const root = resolve(location);
  if (
    root === parse(root).root ||
    lstatSync(root).isSymbolicLink() ||
    !existsSync(join(root, 'uninstall.exe')) ||
    !existsSync(join(root, 'bootstrap.cmd')) ||
    JSON.parse(readFileSync(join(root, 'config', 'installer-manifest.json'), 'utf8')).product !==
      'Gentle-Vanguard'
  ) {
    throw new Error('Not a Gentle-Vanguard installation');
  }
  // Node supports long paths and unlinks pnpm junctions without traversing their targets.
  rmSync(join(root, 'node_modules'), { recursive: true, force: true, maxRetries: 3 });
}

const self = fileURLToPath(import.meta.url);
if (process.argv[1] && resolve(process.argv[1]) === self) {
  removeDependencies(resolve(dirname(self), '../..'));
}
