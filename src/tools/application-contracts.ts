/** Read-only report for tracked TypeScript sources. No importing or executing the applications. */
import { readFileSync, lstatSync } from 'node:fs';
import { posix, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';
import { readJsonOrThrow } from '../core/json-io.js';
import { runSync } from '../core/run-command.js';
import { resolvePorts, type StoragePort } from '../ports/index.js';

type Layer = { id: string; path: string; canDependOn: string[] };
type Edge = { from: string; to: string; typeOnly: boolean };
const scope = (path: string) => path.split('/').slice(0, 2).join('/');

function edges(file: string, source: string): Edge[] {
  const result: Edge[] = [];
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, false);
  for (const node of tree.statements) {
    if (!ts.isImportDeclaration(node) && !ts.isExportDeclaration(node)) continue;
    const spec = node.moduleSpecifier;
    if (!spec || !ts.isStringLiteral(spec) || !/^\.{1,2}\//.test(spec.text)) continue;
    const to = posix.join(posix.dirname(file), spec.text);
    if (!/^(apps|packages|src)\//.test(to) || scope(file) === scope(to)) continue;
    const clause = ts.isImportDeclaration(node) ? node.importClause : node;
    const bindings = ts.isImportDeclaration(node)
      ? node.importClause?.namedBindings
      : node.exportClause;
    const named =
      bindings && (ts.isNamedImports(bindings) || ts.isNamedExports(bindings))
        ? bindings.elements
        : undefined;
    const typeOnly =
      !!clause?.isTypeOnly ||
      (!(ts.isImportDeclaration(node) && node.importClause?.name) &&
        !!named?.length &&
        named.every((e) => e.isTypeOnly));
    result.push({ from: file, to, typeOnly });
  }
  return result;
}

function reachable(graph: Map<string, Set<string>>, start: string, end: string) {
  const pending = [start],
    seen = new Set<string>();
  while (pending.length) {
    const current = pending.pop()!;
    if (current === end) return true;
    if (seen.has(current)) continue;
    seen.add(current);
    for (const next of graph.get(current) ?? []) pending.push(next);
  }
  return false;
}

/** Use a dedicated, empty port for each snapshot. The caller owns its lifetime. */
export function inspectContracts(
  files: Iterable<[string, string]>,
  storage: StoragePort,
  layers: Layer[],
) {
  const prefix = 'contracts/';
  if (storage.count(prefix)) throw Error('Expected an empty contract index');
  let scanned = 0;
  const covered = new Set<string>();
  const rules = new Map(layers.map((l) => [l.path, l]));
  for (const [file, text] of files) {
    const layer = rules.get(scope(file));
    if (layer) covered.add(layer.id);
    const refs = edges(file, text);
    if (refs.length) storage.set(prefix + file, JSON.stringify(refs));
    scanned++;
  }
  if (!scanned) throw Error('No TypeScript sources');
  const graph = new Map<string, Set<string>>();
  const forbidden: Edge[] = [],
    cross: Edge[] = [];
  for (const { value } of storage.list(prefix)) {
    for (const edge of JSON.parse(value) as Edge[]) {
      const from = scope(edge.from),
        to = scope(edge.to);
      const a = rules.get(from),
        b = rules.get(to);
      if (a && b && !a.canDependOn.includes(b.id)) forbidden.push(edge);
      if (!from.startsWith('apps/') && !to.startsWith('apps/')) continue;
      cross.push(edge);
      if (edge.typeOnly) continue;
      if (!graph.has(from)) graph.set(from, new Set());
      graph.get(from)!.add(to);
    }
  }
  const cyclicDirections: string[] = [];
  for (const [from, targets] of graph) {
    for (const to of targets)
      if (reachable(graph, to, from)) cyclicDirections.push(from + ' -> ' + to);
  }
  return {
    scanned,
    covered: [...covered].sort(),
    forbidden,
    cyclicDirections: cyclicDirections.sort(),
    cross,
  };
}

function* sources(): Generator<[string, string]> {
  const tracked = runSync('git', ['ls-files', '-z', '--', 'apps', 'src', 'packages'], {
    maxBuffer: 16 * 1024 * 1024,
  });
  if (tracked.status !== 0) throw Error('Cannot enumerate tracked sources');
  for (const file of tracked.stdout.split('\0')) {
    if (
      !/\.[cm]?tsx?$/.test(file) ||
      /(^|\/)(tests?|__tests__|node_modules|dist|artex-report)\/|\.(test|spec|d)\.[cm]?tsx?$/.test(
        file,
      )
    )
      continue;
    if (!lstatSync(file).isFile()) throw Error('Expected regular source: ' + file);
    yield [file, readFileSync(file, 'utf8')];
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const { layers } = readJsonOrThrow<{ layers: Layer[] }>('config/architecture-rules.json');
  const { storage } = resolvePorts({ env: { GV_STORAGE: 'memory' } });
  try {
    console.log(JSON.stringify(inspectContracts(sources(), storage, layers)));
  } finally {
    storage.close();
  }
}
