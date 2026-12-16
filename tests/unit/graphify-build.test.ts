import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runNpxTsxSync } from '../../src/core/run-command.js';
import { buildGraph, writeGraph } from '../../src/cli/graphify-build.js';

let fixtureRoot = '';

before(() => {
  fixtureRoot = mkdtempSync(join(tmpdir(), 'gv-graphify-'));
  mkdirSync(join(fixtureRoot, 'src'), { recursive: true });
  writeFileSync(
    join(fixtureRoot, 'src', 'math.ts'),
    `export function add(a: number, b: number): number {
  return a + b;
}
export function double(x: number): number {
  return add(x, x);
}
`,
  );
  writeFileSync(
    join(fixtureRoot, 'src', 'app.ts'),
    `import { add } from './math.js';
export class Calculator {
  run(): number {
    return add(1, 2);
  }
}
`,
  );
  writeFileSync(join(fixtureRoot, 'src', 'sample.mjs'), 'export function sample() { return 1; }');
  writeFileSync(join(fixtureRoot, 'src', 'run.js'), "import { sample } from './sample.mjs'; export function run() { return sample(); }");
});

after(() => {
  rmSync(fixtureRoot, { recursive: true, force: true });
});

describe('graphify native builder', () => {
  it('builds file/symbol nodes with contains edges', () => {
    const result = buildGraph({ root: fixtureRoot, roots: ['src'], quiet: true });
    const ids = new Set(result.nodes.map((n) => n.id));
    assert.ok(ids.has('src_math_ts'), 'file node for math.ts');
    assert.ok(ids.has('src_math_ts_add'), 'function node add');
    assert.ok(ids.has('src_app_ts_Calculator'), 'class node Calculator');
    assert.ok(ids.has('src_app_ts_Calculator_run'), 'method node Calculator.run (dot sanitized)');
    assert.ok(
      result.edges.some(
        (e) =>
          e.type === 'contains' && e.source === 'src_math_ts' && e.target === 'src_math_ts_add',
      ),
      'file contains function',
    );
  });

  it('resolves cross-file calls through the import map', () => {
    const result = buildGraph({ root: fixtureRoot, roots: ['src'], quiet: true });
    const cross = result.edges.find(
      (e) =>
        e.type === 'calls' &&
        e.source === 'src_app_ts_Calculator_run' &&
        e.target === 'src_math_ts_add',
    );
    assert.ok(cross, 'expected a cross-file calls edge Calculator.run -> add');
    // Local calls are resolved too (double calls add inside math.ts)
    assert.ok(
      result.edges.some(
        (e) =>
          e.type === 'calls' && e.source === 'src_math_ts_double' && e.target === 'src_math_ts_add',
      ),
      'local calls edge double -> add',
    );
  });

  it('assigns a community to every node', () => {
    const result = buildGraph({ root: fixtureRoot, roots: ['src'], quiet: true });
    assert.ok(result.nodes.every((n) => n.community >= 0));
    assert.ok(result.communities >= 1);
  });

  it('indexes JavaScript modules and resolves imports with an explicit .mjs suffix', () => {
    const result = buildGraph({ root: fixtureRoot, roots: ['src'], quiet: true });
    assert.ok(result.edges.some((edge) =>
      edge.type === 'calls' && edge.source === 'src_run_js_run' && edge.target === 'src_sample_mjs_sample'));
  });

  it('diff --roots includes selected consumers without replacing the shared graph', () => {
    const cli = fileURLToPath(new URL('../../src/cli/graphify.ts', import.meta.url));
    const run = (args: string[]) => runNpxTsxSync(cli, ['diff', '--json', ...args], { cwd: fixtureRoot });
    const out = join(fixtureRoot, 'graphify-out');
    writeGraph(buildGraph({ root: fixtureRoot, roots: ['src'] }), out);
    const original = readFileSync(join(out, 'graph.json'));
    mkdirSync(join(fixtureRoot, 'apps/demo'), { recursive: true });
    writeFileSync(join(fixtureRoot, 'apps/demo/index.ts'),
      "import { add } from '../../src/math.js'; export function total() { return add(2, 3) + add(3, 4); }");
    const result = run(['--roots', 'src,apps/demo,apps', 'src/math.ts']);
    assert.equal(result.status, 0, result.stderr);
    const report = JSON.parse(result.stdout);
    assert.deepEqual(report.roots, ['src', 'apps']);
    assert.equal(report.graphAgeDays, 0);
    assert.deepEqual(report.notInGraph, []);
    assert.equal(report.impact.callers.find((c: { label: string }) => c.label === 'total')?.calls, 1);
    assert.deepEqual(readFileSync(join(out, 'graph.json')), original);
    assert.deepEqual(JSON.parse(run(['apps/demo/index.ts']).stdout).notInGraph, ['apps/demo/index.ts']);
    for (const invalid of ['..', 'missing', 'src/math.ts', 'src,']) {
      assert.notEqual(run(['--roots', invalid, 'src/math.ts']).status, 0);
    }
  });

  it('writeGraph dedupes parallel edges and writes graph.json + report', () => {
    const result = buildGraph({ root: fixtureRoot, roots: ['src'], quiet: true });
    const outDir = join(fixtureRoot, 'graphify-out');
    writeGraph(result, outDir);
    const graph = JSON.parse(readFileSync(join(outDir, 'graph.json'), 'utf8')) as {
      nodes: unknown[];
      links: { key: string }[];
    };
    assert.ok(graph.nodes.length > 0);
    const keys = graph.links.map((l) => l.key);
    assert.equal(new Set(keys).size, keys.length, 'edge keys must be unique');
  });
});
