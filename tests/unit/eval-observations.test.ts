import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { readJsonOrThrow } from '../../src/core/json-io.ts';
import { runNpxTsxSync } from '../../src/core/run-command.ts';
import { evaluateObservations, suiteSchema } from '../../src/review/eval-observations.ts';

const cli = 'src/review/eval-runner.ts';
const startup = 'src/review/eval-quality-gate.ts';
const suite = readJsonOrThrow<{
  name: string;
  version: string;
  cases: { id: string; input: unknown }[];
}>('.eval/suites/engram-memory.json');

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'gv-eval-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'observations.json');
  const evidence = {
    suite: suite.name,
    version: suite.version,
    cases: suite.cases.map(({ id, input }, i) => ({
      id,
      input,
      actual: [{ status: 'ok' }, { count: 1 }, { count: 0 }, { count: 3 }, { count: 0 }][i],
    })),
  };
  function run(script: string, ...args: string[]) {
    writeFileSync(file, JSON.stringify(evidence));
    return runNpxTsxSync(script, [...args, '--export'], {
      timeout: 15_000,
      env: { GENTLE_TENANT_EVAL_DIR: dir, GENTLE_VANGUARD_BASE_DIR: process.cwd() },
    });
  }
  return { dir, file, evidence, run };
}

test('optional startup cannot approve CodeGraph based on expectations alone', (t) => {
  const { run } = fixture(t);
  const result = run(startup, '--suite=codegraph-search');
  assert.equal(result.status, 2, result.stderr);
  assert.equal(JSON.parse(result.stdout).verdict, 'NOT_VERIFIED');
});

test('both CLI dialects accept observed successes and export the tenant receipt', (t) => {
  const { run, file, evidence, dir } = fixture(t);
  evidence.cases.reverse();
  const result = run(cli, '--suite', suite.name, '--observations', file);
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.verdict, 'PASS');
  assert.equal(report.passed, 5);
  const folder = join(dir, 'results', suite.name);
  assert.deepEqual(readJsonOrThrow(join(folder, readdirSync(folder)[0])), report);
  const other = run(
    startup,
    '--suitePath',
    '.eval/suites/engram-memory.json',
    '--observations',
    file,
    '--outputDir',
    dir,
  );
  assert.equal(other.status, 0, other.stderr);
  assert.equal(JSON.parse(other.stdout).verdict, 'PASS');
  assert.equal(readdirSync(join(dir, suite.name)).length, 1);
});

test('a required failure blocks even when 4/5 meets the Engram gate', (t) => {
  const { run, file, evidence, dir } = fixture(t);
  evidence.cases[0].actual = { status: 'failed' };
  const result = run(
    cli,
    '--suite-path',
    '.eval/suites/engram-memory.json',
    '--observations',
    file,
    '--output-dir',
    dir,
  );
  assert.equal(result.status, 1, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.verdict, 'FAIL');
  assert.equal(report.passed, 4);
  assert.equal(report.cases[0].status, 'fail');
});

const policy = readJsonOrThrow('config/eval-gates.json');

for (const [name, actual] of [
  [
    'codegraph-search',
    [{ count: 2 }, { count: 0 }, { kinds: ['class'] }, { count: 0 }, { count: 3 }],
  ],
  [
    'dashboard-metrics',
    [{ status: 200 }, { count: 1 }, { status: 200 }, { status: 200 }, { status: 200 }],
  ],
] as const) {
  test(name + ' checks each observed result, including a permitted zero', () => {
    const definition = suiteSchema.parse(readJsonOrThrow('.eval/suites/' + name + '.json'));
    const data = {
      suite: name,
      version: definition.version,
      cases: definition.cases.map(({ id, input }, i) => ({ id, input, actual: actual[i] })),
    };
    const score = () => evaluateObservations(definition, data, policy);
    assert.equal(score().verdict, 'PASS');
    if (name === 'codegraph-search') {
      Object.assign(data.cases[0], { actual: { count: 0 } });
      Object.assign(data.cases[1], { actual: { count: 1 } });
      Object.assign(data.cases[2], { actual: { kinds: ['function'] } });
      Object.assign(data.cases[4], { actual: { count: 4 } });
      assert.equal(score().failed, 4);
    } else {
      Object.assign(data.cases[0], { actual: { status: 503 } });
      assert.equal(score().failed, 1);
    }
    assert.equal(score().verdict, 'FAIL');
  });
}

test('missing, stale, ambiguous and malformed evidence cannot be approved', (t) => {
  const { evidence } = fixture(t);
  const definition = suiteSchema.parse(suite);
  const score = (data: unknown) => evaluateObservations(definition, data, policy);
  assert.throws(() => suiteSchema.parse({ ...suite, cases: [] }));
  assert.throws(() => score({ ...evidence, suite: 'other' }));
  assert.throws(() => score({ ...evidence, version: '0.9' }));
  assert.throws(() => score({ ...evidence, cases: evidence.cases.slice(1) }));
  assert.throws(() =>
    score({ ...evidence, cases: [evidence.cases[1], ...evidence.cases.slice(1)] }),
  );
  const item = evidence.cases[1];
  for (const actual of [undefined, {}, { count: -1 }, { count: 1.5 }, { count: '1' }]) {
    assert.throws(() =>
      score({
        ...evidence,
        cases: [evidence.cases[0], { ...item, actual }, ...evidence.cases.slice(2)],
      }),
    );
  }
  item.input = { query: 'unrelated' };
  assert.throws(() => score(evidence));
});

test('unknown scorers and unconfigured gates do not grant approval', (t) => {
  const { evidence } = fixture(t);
  const definition = suiteSchema.parse(suite);
  assert.throws(() =>
    evaluateObservations(definition, evidence, {
      defaultMinScore: 0,
      defaultMinPassRate: 0,
      gates: {},
    }),
  );
  definition.cases[0].scorer = 'unknown';
  definition.cases[0].required = false;
  assert.throws(() => evaluateObservations(definition, evidence, policy), /Unknown scorer/);
});

test('explicit optional failures obey both gate limits, defaults and advisory mode', (t) => {
  const { evidence } = fixture(t);
  const definition = suiteSchema.parse(suite);
  const item = definition.cases[0];
  item.expected = { statusText: 'ok' };
  item.required = false;
  assert.equal(evaluateObservations(definition, evidence, policy).passed, 5);
  evidence.cases[0].actual = { status: 'failed' };
  assert.equal(evaluateObservations(definition, evidence, policy).verdict, 'PASS');
  const gate = { blockPipeline: true, alertOnFail: false };
  const settings = {
    defaultMinScore: 0.801,
    defaultMinPassRate: 0.8,
    gates: { [suite.name]: gate },
  };
  const score = () => evaluateObservations(definition, evidence, settings);
  assert.equal(score().verdict, 'FAIL');
  settings.defaultMinScore = 0.8;
  settings.defaultMinPassRate = 0.801;
  assert.equal(score().verdict, 'FAIL');
  gate.blockPipeline = false;
  assert.equal(score().verdict, 'WARNING');
  item.required = true;
  assert.equal(score().verdict, 'FAIL');
});
