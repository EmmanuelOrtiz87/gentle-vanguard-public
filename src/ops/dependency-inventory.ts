import { pathToFileURL } from 'node:url';
import { runSync } from '../core/run-command.js';

// Presence of a lock does not establish coverage, installation or a security verdict.
const catalog: Record<string, RegExp> = {
  javascript:
    /^(package\.json|package-lock\.json|npm-shrinkwrap\.json|pnpm-(lock|workspace)\.yaml|yarn\.lock)$/,
  bun: /^(bun\.lockb?|bunfig\.toml)$/,
  rust: /^Cargo\.(toml|lock)$/,
  go: /^go\.(mod|sum|work|work\.sum)$/,
  ruby: /^(Gemfile(\.lock)?|.+\.gemspec)$/,
  python:
    /^(pyproject\.toml|requirements[^/]*\.(txt|in)|setup\.(py|cfg)|Pipfile(\.lock)?|(uv|poetry|pdm)\.lock)$/,
  dotnet: /^(.+\.(cs|fs|vb)proj|packages\.lock\.json|Directory\.Packages\.props)$/,
  gradle: /^(build\.gradle(\.kts)?|gradle\.lockfile|libs\.versions\.toml)$/,
};
export function inventory(tree: string) {
  const entries: { ecosystem: string; path: string; blob: string }[] = [];
  const omitted: string[] = [];
  for (const line of tree.split('\0')) {
    if (!line) continue;
    const split = line.indexOf('\t');
    const [mode, kind, blob] = line.slice(0, split).split(' ');
    const path = line.slice(split + 1);
    if (split < 0 || !path || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(blob))
      throw Error('Entrada Git incompleta');
    if (path.startsWith('apps/artex-report/'))
      throw Error('Revisar la cuarentena antes de inventariar');
    if (kind === 'commit') {
      omitted.push(path);
      continue;
    }
    const name = path.slice(path.lastIndexOf('/') + 1);
    const ecosystem = Object.keys(catalog).find((key) => catalog[key].test(name));
    if (!ecosystem) continue;
    if (kind !== 'blob' || !/^100(644|755)$/.test(mode)) {
      omitted.push(path);
      continue;
    }
    entries.push({ ecosystem, path, blob });
  }
  const counts = Object.fromEntries(
    Object.keys(catalog).map((key) => [key, entries.filter((e) => e.ecosystem === key).length]),
  );
  return { counts, omitted, entries };
}
function git(args: string[]) {
  const result = runSync('git', ['--no-optional-locks', ...args], {
    timeout: 30000,
    maxBuffer: 32 * 1024 * 1024,
  });
  if (result.status !== 0 || result.error) throw Error('No se pudo leer el árbol Git');
  return result.stdout;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.length !== 2) throw Error('Usage: npm run deps:inventory');
  const commit = git(['rev-parse', '--verify', 'HEAD']).trim();
  const tree = git(['ls-tree', '-rz', '--full-tree', commit]);
  if (!tree.endsWith('\0')) throw Error('Inventario vacío o truncado');
  console.log(JSON.stringify({ commit, ...inventory(tree) }));
}
