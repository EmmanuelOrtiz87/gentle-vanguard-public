/** Verify direct runtime and development packages against a frozen, isolated install. */
import { readFileSync, realpathSync, existsSync } from 'node:fs';
import { resolve, relative, isAbsolute, dirname, join, sep, basename } from 'node:path';
import { pathToFileURL } from 'node:url';
import { load } from 'js-yaml';
import { readJsonOrThrow } from '../core/json-io.js';

type Manifest = {
  name?: string;
  version?: string;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  workspaces?: string[];
};
type Importer = Record<string, Record<string, { version: string; specifier: string }>>;
type NpmEntry = Manifest & { link?: boolean; resolved?: string };

function inside(base: string, path: string) {
  const rel = relative(base, path);
  if (isAbsolute(rel) || rel.split(sep)[0] === '..')
    throw Error('Outside isolated install: ' + path);
  return path;
}
function locate(root: string, dir: string, name: string) {
  const parts = name.split('/');
  const leaf = parts.at(-1)!;
  if (
    parts.length > 2 ||
    (parts.length === 2 && !/^@[\w.-]+$/.test(parts[0])) ||
    !/^[\w.-]+$/.test(leaf) ||
    leaf === '.' ||
    leaf === '..'
  )
    throw Error('Invalid package name');
  for (let current = dir; ; current = dirname(current)) {
    const path = join(current, 'node_modules', name);
    if (existsSync(join(path, 'package.json'))) return path;
    if (current === root) throw Error('Missing direct dependency ' + name);
  }
}
export function installedLocks(boundary: string, file: string) {
  const base = realpathSync(boundary);
  const lock = inside(base, realpathSync(file));
  const root = dirname(lock);
  const checked = (p: string) => inside(base, realpathSync(p));
  const manifest = (dir: string) => readJsonOrThrow<Manifest>(checked(join(dir, 'package.json')));
  const npm = basename(lock) === 'package-lock.json';
  if (!npm && basename(lock) !== 'pnpm-lock.yaml') throw Error('Unsupported lock');
  const packages = npm
    ? readJsonOrThrow<{ packages: Record<string, NpmEntry> }>(lock).packages
    : undefined;
  const yaml = npm
    ? undefined
    : (load(readFileSync(lock, 'utf8')) as {
        importers: Record<string, Importer>;
        overrides?: Record<string, string>;
      });
  const importers = yaml?.importers;
  const paths = npm ? ['.', ...(manifest(root).workspaces ?? [])] : Object.keys(importers!);
  if (!paths.includes('.')) throw Error('Missing root importer');
  const rows = [];
  for (const path of paths) {
    const dir = inside(root, resolve(root, path));
    const pkg = manifest(dir);
    const entries = { ...pkg.dependencies, ...pkg.devDependencies };
    for (const [name, range] of Object.entries(entries)) {
      const local = locate(root, dir, name);
      const installed = manifest(local);
      let expected: string | undefined;
      let linked: string | undefined;
      if (packages) {
        const owner = packages[path === '.' ? '' : path];
        if ((owner?.devDependencies?.[name] ?? owner?.dependencies?.[name]) !== range)
          throw Error('Stale npm manifest ' + path + ' ' + name);
        const key = relative(root, local).split(sep).join('/');
        const entry = packages[key];
        if (entry?.link) {
          if (!entry.resolved) throw Error('Unresolved workspace ' + name);
          linked = resolve(root, entry.resolved);
        } else expected = entry?.version;
      } else {
        const importer = importers![path];
        const entry = importer.devDependencies?.[name] ?? importer.dependencies?.[name];
        if (!entry || (entry.specifier !== range && entry.specifier !== yaml?.overrides?.[name]))
          throw Error(
            'Stale importer ' + path + ' ' + name + ' ' + entry?.specifier + ' vs ' + range,
          );
        if (entry.version.startsWith('link:')) linked = resolve(dir, entry.version.slice(5));
        else expected = entry.version.split('(')[0];
      }
      if (linked) {
        if (checked(local) !== checked(linked)) throw Error('Unexpected link ' + name);
        expected = manifest(linked).version;
      }
      if (!expected || installed.version !== expected || installed.name !== name)
        throw Error(
          'Lock mismatch ' +
            path +
            ' ' +
            name +
            ' ' +
            expected +
            ' vs ' +
            installed.name +
            '@' +
            installed.version,
        );
      rows.push({ path, name, version: expected, linked: !!linked });
    }
  }
  if (!rows.length) throw Error('No installed direct dependencies');
  return { importers: paths.length, count: rows.length, rows };
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  if (process.argv.length !== 4) throw Error('Usage: installed-locks.ts <isolated-root> <lock>');
  console.log(JSON.stringify(installedLocks(process.argv[2], process.argv[3])));
}
