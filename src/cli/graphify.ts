#!/usr/bin/env node
import { execFileSync } from 'child_process';
import { existsSync, readFileSync, realpathSync, statSync } from 'fs';
import { isAbsolute, relative, resolve, sep } from 'path';
import { buildGraph, graphSnapshot, runBuild } from './graphify-build.js';
import { computeDiffImpact, type Graph, type GraphEdge, type GraphNode } from './graphify-diff.js';

const ROOT = resolve(process.cwd());
const GRAPH_PATH = resolve(ROOT, 'graphify-out', 'graph.json');

function usage(): never {
  console.log(`Usage:
  graphify build                                    # native AST rebuild of graph.json
  graphify query "<text>" [--max N] [--json]
  graphify explain "<node_id>" [--json]
  graphify affected "<node_id-or-file>" [--max N] [--json]
  graphify diff [--staged] [paths...] [--max N] [--json]
    --roots a,b    # AST en memoria limitado a estas carpetas, sin escribir graph.json
  graphify path "<from_node>" "<to_node>" [--json]
  graphify update .                                 # rebuild (same as build)
  graphify status [--json]`);
  process.exit(1);
}

function selectedRoots(arg: string): string[] {
  const root = realpathSync(ROOT);
  const dirs = arg.split(',').map((s) => {
    const dir = s.trim();
    if (!dir || isAbsolute(dir) || dir.startsWith('--') || dir.split(/[\\/]/).includes('..')) {
      throw new Error('--roots requiere carpetas relativas dentro del repositorio');
    }
    const actual = realpathSync(resolve(root, dir));
    const path = relative(root, actual);
    if (
      path === '..' ||
      path.startsWith('..' + sep) ||
      isAbsolute(path) ||
      !statSync(actual).isDirectory()
    ) {
      throw new Error('Carpeta fuera del alcance o no válida: ' + dir);
    }
    return path.split(sep).join('/') || '.';
  });
  // Nested roots would duplicate symbols and inflate the number of call sites.
  const unique = [...new Set(dirs)];
  return unique.filter((d) => !unique.some((p) => p !== d && (p === '.' || d.startsWith(p + '/'))));
}

function parseArgs() {
  // Some shells/pnpm pass a literal '--' separator (e.g. `pnpm graphify -- build`
  // under bash in CI). Strip a leading '--' so the command is parsed consistently.
  let args = process.argv.slice(2);
  if (args[0] === '--') args = args.slice(1);
  const command = args[0] ?? 'status';
  let max = 20;
  let json = false;
  let staged = false;
  let roots: string[] | undefined;
  const positional: string[] = [];

  for (let i = 1; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--json') {
      json = true;
    } else if (arg === '--max' || arg === '--max-results') {
      max = Number.parseInt(args[++i] ?? '', 10) || max;
    } else if (command === 'diff' && arg === '--roots') {
      if (roots) throw new Error('Usá una sola lista de carpetas separadas por comas');
      roots = selectedRoots(args[++i] ?? '');
    } else if (arg === '--staged') {
      staged = true;
    } else {
      positional.push(arg);
    }
  }

  return { command, positional, max, json, staged, roots };
}

function loadGraph(): Graph {
  if (!existsSync(GRAPH_PATH)) {
    throw new Error(`graphify graph not found: ${GRAPH_PATH}`);
  }
  return JSON.parse(readFileSync(GRAPH_PATH, 'utf-8')) as Graph;
}

function edgesOf(graph: Graph): GraphEdge[] {
  return graph.links ?? graph.edges ?? [];
}

function normalize(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9_.:/\\-]+/g, ' ')
    .trim();
}

function scoreNode(node: GraphNode, terms: string[]): number {
  const haystack = normalize(
    [
      node.id,
      node.label,
      node.norm_label,
      node.source_file,
      node.source_location,
      node.file_type,
      node.community?.toString(),
    ]
      .filter(Boolean)
      .join(' '),
  );

  let score = 0;
  for (const term of terms) {
    if (haystack.includes(term)) score += term.length;
  }
  if (node.label && terms.some((term) => normalize(node.label ?? '') === term)) score += 20;
  if (terms.some((term) => normalize(node.id) === term)) score += 30;
  return score;
}

function print(data: unknown, json: boolean): void {
  if (json) {
    console.log(JSON.stringify(data, null, 2));
    return;
  }
  if (Array.isArray(data)) {
    for (const item of data) {
      if ('id' in item) {
        const node = item as GraphNode & { score?: number };
        console.log(
          `${node.id}  ${node.label ?? ''}  ${node.source_file ?? ''}${node.source_location ? `:${node.source_location}` : ''}`,
        );
      } else {
        console.log(JSON.stringify(item));
      }
    }
    return;
  }
  console.log(JSON.stringify(data, null, 2));
}

function status(json: boolean): void {
  const stat = existsSync(GRAPH_PATH) ? statSync(GRAPH_PATH) : null;
  const graph = stat ? loadGraph() : { nodes: [] };
  const result = {
    graph: GRAPH_PATH,
    exists: Boolean(stat),
    sizeBytes: stat?.size ?? 0,
    updatedAt: stat?.mtime.toISOString() ?? null,
    nodes: graph.nodes?.length ?? 0,
    edges: edgesOf(graph).length,
  };
  print(result, json);
}

function query(text: string, max: number, json: boolean): void {
  if (!text) usage();
  const graph = loadGraph();
  const terms = normalize(text)
    .split(/\s+/)
    .filter((term) => term.length > 1);
  const matches = graph.nodes
    .map((node) => ({ ...node, score: scoreNode(node, terms) }))
    .filter((node) => node.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, max);
  print(matches, json);
}

function explain(id: string, json: boolean): void {
  if (!id) usage();
  const graph = loadGraph();
  const node = graph.nodes.find((candidate) => candidate.id === id);
  if (!node) {
    throw new Error(`node not found: ${id}`);
  }
  const related = edgesOf(graph)
    .filter((edge) => edge.source === id || edge.target === id)
    .slice(0, 50);
  print({ node, relatedEdges: related }, json);
}

function affected(idOrFile: string, max: number, json: boolean): void {
  if (!idOrFile) usage();
  const graph = loadGraph();
  const nodes = graph.nodes.filter(
    (node) =>
      node.id === idOrFile || node.source_file === idOrFile || node.source_file?.includes(idOrFile),
  );
  const ids = new Set(nodes.map((node) => node.id));
  const relatedIds = new Set<string>();
  for (const edge of edgesOf(graph)) {
    if (ids.has(edge.source)) relatedIds.add(edge.target);
    if (ids.has(edge.target)) relatedIds.add(edge.source);
  }
  const relatedNodes = graph.nodes.filter((node) => relatedIds.has(node.id)).slice(0, max);
  print({ input: idOrFile, matchedNodes: nodes.slice(0, max), affected: relatedNodes }, json);
}

function pathBetween(from: string, to: string, json: boolean): void {
  if (!from || !to) usage();
  const graph = loadGraph();
  const edges = edgesOf(graph);
  const adjacency = new Map<string, string[]>();
  for (const edge of edges) {
    if (!adjacency.has(edge.source)) adjacency.set(edge.source, []);
    adjacency.get(edge.source)?.push(edge.target);
    if (!adjacency.has(edge.target)) adjacency.set(edge.target, []);
    adjacency.get(edge.target)?.push(edge.source);
  }

  const queue: string[][] = [[from]];
  const seen = new Set<string>([from]);
  while (queue.length > 0) {
    const current = queue.shift()!;
    const last = current[current.length - 1];
    if (last === to) {
      print({ found: true, path: current }, json);
      return;
    }
    if (current.length > 12) continue;
    for (const next of adjacency.get(last) ?? []) {
      if (!seen.has(next)) {
        seen.add(next);
        queue.push([...current, next]);
      }
    }
  }
  print({ found: false, path: [] }, json);
}

function diffCommand(
  positional: string[],
  max: number,
  json: boolean,
  staged: boolean,
  roots?: string[],
): void {
  let files = positional;
  if (files.length === 0) {
    const gitArgs = staged ? ['diff', '--cached', '--name-only'] : ['diff', '--name-only', 'HEAD'];
    const out = execFileSync('git', gitArgs, {
      encoding: 'utf-8',
      cwd: ROOT,
      windowsHide: true,
    });
    files = out
      .split(/\r?\n/)
      .map((file) => file.trim())
      .filter(Boolean);
  }
  if (files.length === 0) {
    print(
      {
        files: [],
        impact: { callers: [], callees: [] },
        notInGraph: [],
        note: 'sin cambios respecto a HEAD',
      },
      json,
    );
    return;
  }
  const local = roots ? buildGraph({ roots, quiet: true }) : undefined;
  const graph = local ? graphSnapshot(local) : loadGraph();
  const report = computeDiffImpact(graph, files, max);
  const ageDays = local
    ? 0
    : Math.floor((Date.now() - statSync(GRAPH_PATH).mtime.getTime()) / 86_400_000);
  const stale = ageDays > 7;
  const result = {
    staged,
    ...(local ? { roots, indexedFiles: local.files } : {}),
    graphAgeDays: ageDays,
    stale,
    hint: stale
      ? 'grafo stale (>7 dias): correr `npm run graphify -- build` antes de confiar en el impacto'
      : undefined,
    ...report,
  };
  if (json) {
    print(result, true);
    return;
  }
  console.log(
    `graphify diff — ${files.length} archivo(s)${staged ? ' (staged)' : ''} · grafo ${ageDays}d${stale ? ' STALE' : ''}`,
  );
  if (local)
    console.log('  AST en memoria · solo ' + roots?.join(', ') + ' · ' + local.files + ' archivos');
  for (const touched of report.files) {
    console.log(`\n${touched.file}`);
    console.log(
      `  tocados: ${touched.matchedSymbols.length} símbolos · ${touched.fileNodes.length} file-nodes`,
    );
    for (const symbol of touched.matchedSymbols.slice(0, 10)) {
      console.log(
        `    · ${symbol.label ?? symbol.id}${symbol.source_location ? `:${symbol.source_location}` : ''}`,
      );
    }
    if (touched.matchedSymbols.length > 10)
      console.log(`    · … +${touched.matchedSymbols.length - 10} más`);
  }
  console.log(`\ncallers impactados (${report.impact.callers.length}):`);
  for (const caller of report.impact.callers.slice(0, max)) {
    console.log(
      `  → ${caller.id} (${caller.calls} llamada(s)) ${caller.source_file ?? ''}:${caller.source_location ?? ''}`,
    );
  }
  console.log(`callees del cambio (${report.impact.callees.length}):`);
  for (const callee of report.impact.callees.slice(0, max)) {
    console.log(`  ← ${callee.id} ${callee.source_file ?? ''}:${callee.source_location ?? ''}`);
  }
  if (report.notInGraph.length) {
    console.log(
      `\n⚠ ${report.notInGraph.length} archivo(s) fuera del grafo: ${report.notInGraph.join(', ')}`,
    );
    console.log(
      '  Revisá las raíces, extensiones y exclusiones. Usá diff --roots para incluir otras apps en memoria.',
    );
  }
}

function update(target: string, json: boolean): void {
  if (target !== '.' && target !== ROOT) usage();
  // Native rebuild — the graph snapshot is no longer external state
  runBuild({ quiet: json });
  status(json);
  if (!json) {
    console.log(
      'CodeGraph freshness is handled separately by src/integrations/codegraph-sync-autostart.ts.',
    );
  }
}

function main(): void {
  try {
    const { command, positional, max, json, staged, roots } = parseArgs();
    switch (command) {
      case 'status':
        status(json);
        break;
      case 'build':
        runBuild({ quiet: json });
        status(json);
        break;
      case 'query':
        query(positional.join(' '), max, json);
        break;
      case 'explain':
        explain(positional[0] ?? '', json);
        break;
      case 'affected':
        affected(positional[0] ?? '', max, json);
        break;
      case 'diff':
        diffCommand(positional, max, json, staged, roots);
        break;
      case 'path':
        pathBetween(positional[0] ?? '', positional[1] ?? '', json);
        break;
      case 'update':
        update(positional[0] ?? '', json);
        break;
      default:
        usage();
    }
  } catch (error) {
    console.error(`[graphify] ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}

main();
