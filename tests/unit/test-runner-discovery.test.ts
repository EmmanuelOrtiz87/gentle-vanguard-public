import assert from 'node:assert/strict';
import { globSync } from 'node:fs';
import test from 'node:test';
import { assertCompleteInventory, discoverSuites } from '../../src/review/test-suite-discovery.ts';

const suites = discoverSuites({ quick: false, all: false });
const files = suites.flatMap((suite) => suite.files);

test('the default runner schedules every real unit and integration test exactly once', () => {
  const expected = globSync(
    'tests/{unit,integration}/**/*.{test,spec}.{ts,js,tsx,jsx,cts,mts,cjs,mjs}',
    {
      exclude: [
        '**/.tmp/**',
        '**/node_modules/**',
        '**/dist/**',
        '**/.session/**',
        '**/.runtime/**',
      ],
    },
  ).map((file) => file.replaceAll('\\', '/'));
  assert.deepEqual(
    files.filter((file) => /^tests\/(unit|integration)\//.test(file)).sort(),
    expected.sort(),
  );
});

test('nested files use their own runner, including JavaScript and Node fixtures mentioning Vitest', () => {
  const engine = (path: string) => suites.find((suite) => suite.files.includes(path))?.engine;
  assert.equal(engine('tests/unit/mcp/skill-server.test.ts'), 'vitest');
  assert.equal(engine('tests/integration/cloud-connectors/cloud-connectors.test.ts'), 'vitest');
  assert.equal(engine('tests/integration/api-health.test.js'), 'node');
  assert.equal(engine('tests/unit/duplicate-mechanism-gate.test.ts'), 'node');
  assert.equal(engine('tests/unit/rdd/rdd-kill-switch.test.ts'), 'node');
});

test('small batches preserve the scanner isolation and original time limits', () => {
  const scanner = 'tests/unit/secret-scanner.test.ts';
  assert.deepEqual(suites.find((s) => s.files.includes(scanner))?.files, [scanner]);
  for (const suite of suites) {
    assert.ok(suite.files.length > 0 && suite.files.length <= 20);
    assert.ok(suite.files.join(' ').length <= 8000);
    const [first] = suite.files;
    if (first.startsWith('tests/unit/')) assert.equal(suite.timeout, 90_000);
    if (first.startsWith('tests/integration/')) assert.equal(suite.timeout, 120_000);
  }
});

test('quick mode keeps only the two core suites', () => {
  const quick = discoverSuites({ quick: true, all: true });
  assert.deepEqual(
    quick.map((s) => s.name),
    ['Config Tests', 'Workflow Tests'],
  );
});

test('all selects every local test exactly once, including smoke, delegation, e2e and eval', () => {
  const complete = discoverSuites({ quick: false, all: true });
  const scheduled = complete.flatMap((suite) => suite.files);
  const expected = globSync('tests/**/*', {
    exclude: ['**/.tmp/**', '**/node_modules/**', '**/dist/**', '**/.session/**', '**/.runtime/**'],
  })
    .map((path) => path.replaceAll('\\', '/'))
    .filter((path) => /\.(test|spec)\.(?:[cm]?[jt]s|[jt]sx)$/.test(path));
  assert.deepEqual(scheduled.sort(), expected.sort());
  const engine = (file: string) => complete.find((s) => s.files.includes(file))?.engine;
  for (const file of [
    'tests/delegation/auto-delegation.test.ts',
    'tests/smoke/retired-integrations.test.mjs',
    'tests/smoke/stack-smoke.test.ts',
    'tests/smoke/render-slides.test.ts',
    'tests/e2e/delivery-resume.test.ts',
    'tests/e2e/rdd-gates-evidence.test.ts',
    'tests/e2e/session-lifecycle.test.ts',
    'tests/e2e/release-workflow.test.ts',
    'tests/gga-comprehensive.test.ts',
  ]) {
    assert.equal(engine(file), 'node', file);
    assert.ok(!files.includes(file), file);
  }
  const evaluation = complete.filter((suite) => suite.config === 'vitest.eval.config.ts');
  assert.ok(evaluation.every((s) => s.engine === 'vitest' && s.timeout === 180_000));
  assert.ok(evaluation.some((s) => s.files.includes('tests/eval/health-check.test.ts')));
  assert.ok(
    evaluation.some(
      (s) => s.files.length === 1 && s.files[0] === 'tests/eval/dashboard-build.test.ts',
    ),
  );
  assert.equal(
    complete.find((s) => s.files.includes('tests/e2e/release-workflow.test.ts'))?.timeout,
    120_000,
  );
  assert.ok(complete.every((suite) => suite.timeout <= 180_000));
  assert.ok(complete.every((suite) => suite.files.length > 0));
});

test('all fails before execution on unclassified, duplicate or missing files', () => {
  assert.throws(
    () => assertCompleteInventory(suites, [...files, 'tests/new/example.test.mts']),
    /Unscheduled.*example/,
  );
  assert.throws(() => assertCompleteInventory([...suites, suites[0]], files), /Duplicate/);
  assert.throws(() => assertCompleteInventory(suites, files.slice(1)), /missing/);
});

test('Vitest evaluates files sequentially with the supported v4 options', async () => {
  const { default: config } = await import('../../vitest.eval.config.ts');
  assert.equal(config.test?.pool, 'forks');
  assert.equal(config.test?.fileParallelism, false);
  assert.equal(config.test?.maxWorkers, 1);
  assert.ok(!('poolOptions' in (config.test ?? {})));
});
