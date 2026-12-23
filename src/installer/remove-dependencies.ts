// Embedded by NSIS as a standalone .mts file outside the installation.
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readdirSync, rmSync, rmdirSync, unlinkSync } from 'node:fs';
import { dirname, join, parse, resolve, relative, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';

function stat(path: string) {
  return lstatSync(path, { throwIfNoEntry: false });
}

function checkParents(directory: string): void {
  for (let path = directory; path !== parse(path).root; path = dirname(path)) {
    const info = stat(path);
    if (info && (!info.isDirectory() || info.isSymbolicLink()))
      throw new Error('Unsafe installation path');
  }
}

function digest(file: string): string {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

export function inventory(root: string): Record<string, string> {
  const files: Record<string, string> = Object.create(null);
  for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (entry.isSymbolicLink()) throw new Error('Linked payload');
    const file = join(entry.parentPath, entry.name);
    if (entry.isFile()) files[relative(root, file)] = digest(file);
  }
  return files;
}

export function removeDependencies(location: string): void {
  const root = resolve(location);
  checkParents(join(root, 'config'));
  const modules = join(root, 'node_modules');
  checkParents(modules);
  if (
    root === parse(root).root ||
    !stat(join(root, 'uninstall.exe'))?.isFile() ||
    !stat(join(root, 'bootstrap.cmd'))?.isFile() ||
    !stat(join(root, 'config', 'installer-manifest.json'))?.isFile() ||
    JSON.parse(readFileSync(join(root, 'config', 'installer-manifest.json'), 'utf8')).product !==
      'Gentle-Vanguard'
  ) {
    throw new Error('Not a Gentle-Vanguard installation');
  }
  // Only the managed pnpm tree is disposable. Never follow a replacement junction.
  if (stat(join(modules, '.modules.yaml'))?.isFile()) {
    rmSync(modules, { recursive: true, force: true, maxRetries: 3 });
  }
}

export function removePayload(location: string, files: Record<string, string>): void {
  const root = resolve(location);
  const directories = new Set<string>();
  const owned: string[] = [];
  for (const [name, hash] of Object.entries(files)) {
    if (
      isAbsolute(name) ||
      name
        .split(/[\\/]/)
        .some((part) => !part || part === '.' || part === '..' || part.includes(':')) ||
      !/^[a-f0-9]{64}$/.test(hash)
    )
      throw new Error('Invalid inventory');
    const file = join(root, name);
    checkParents(dirname(file));
    if (stat(file)?.isFile() && digest(file) === hash) {
      owned.push(file);
      for (let dir = dirname(file); dir !== root; dir = dirname(dir)) directories.add(dir);
    }
  }
  removeDependencies(root);
  for (const file of owned) unlinkSync(file);
  for (const dir of [...directories].sort((left, right) => right.length - left.length)) {
    if (readdirSync(dir).length === 0) rmdirSync(dir);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [location, manifest] = process.argv.slice(2);
  if (!location || !manifest) throw new Error('Missing installation or inventory');
  removePayload(location, JSON.parse(readFileSync(manifest, 'utf8')));
}
