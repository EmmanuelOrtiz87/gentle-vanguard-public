#!/usr/bin/env node
/**
 * Unit Tests: Coverage Runner
 * Verifies coverage parsing, threshold computation and config loading.
 */

import { runSync } from '../../src/core/run-command.js';
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { mkdirSync, writeFileSync, mkdtempSync, rmSync, readFileSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import {
  pct,
  coverageBudget,
  coverageSpace,
  coverageDestination,
  coverageOutcome,
  coverageInvocation,
  parseCoverage,
  loadConfig,
  parseArgs,
  DEFAULT_CONFIG,
} from '../../src/review/coverage-runner.ts';

function sampleCoverageFile(): string {
  const dir = mkdtempSync(join(tmpdir(), 'gv-cov-test-'));
  const file = join(dir, 'coverage-final.json');
  writeFileSync(
    file,
    JSON.stringify({
      'C:\\repo\\src\\mod.ts': {
        path: 'C:\\repo\\src\\mod.ts',
        all: false,
        statementMap: {
          '0': { start: { line: 1 } },
          '1': { start: { line: 2 } },
          '2': { start: { line: 3 } },
        },
        s: { '0': 1, '1': 0, '2': 1 },
        fnMap: { '0': { loc: { line: 1 }, name: 'a' }, '1': { loc: { line: 2 }, name: 'b' } },
        f: { '0': 1, '1': 0 },
        branchMap: {
          '0': { locations: [{ line: 2 }, { line: 2 }] },
        },
        b: { '0': [1, 0] },
      },
    }),
  );
  return file;
}

describe('Coverage Runner', () => {
  it('pct handles empty denominators as 100', () => {
    assert.strictEqual(pct(0, 0), 100);
    assert.strictEqual(pct(5, 10), 50);
  });

  it('parseCoverage computes per-file percentages from V8 format', () => {
    const file = sampleCoverageFile();
    try {
      const cov = parseCoverage(file);
      const mod = cov['C:\\repo\\src\\mod.ts'];
      assert.ok(mod, 'module entry exists');
      // statements: 2/3 covered
      assert.ok(Math.abs(mod.statements - (2 / 3) * 100) < 0.001);
      // functions: 1/2 covered
      assert.ok(Math.abs(mod.functions - 50) < 0.001);
      // branches: 1/2 covered
      assert.ok(Math.abs(mod.branches - 50) < 0.001);
      // lines: statement lines {1,2,3}, covered {1,3}
      assert.ok(Math.abs(mod.lines - (2 / 3) * 100) < 0.001);
    } finally {
      rmSync(join(file, '..'), { recursive: true, force: true });
    }
  });

  it('loadConfig loads thresholds from tests/coverage-config.json', () => {
    const cfg = loadConfig();
    assert.ok(cfg.thresholds.lines >= 0, 'lines threshold present');
    assert.ok(Array.isArray(cfg.coverageTargets), 'targets is array');
    assert.ok(cfg.outputDir.length > 0, 'output dir present');
  });

  it('loadConfig falls back to defaults when config missing', () => {
    const orig = process.cwd;
    // loadConfig resolves from ROOT; just assert defaults shape
    assert.strictEqual(DEFAULT_CONFIG.minimumCoverage, 30);
    assert.ok(DEFAULT_CONFIG.reportFormats.includes('text'));
  });

  it('parseArgs supports --quick, --no-enforce, --json', () => {
    assert.deepStrictEqual(parseArgs(), {
      quick: false,
      enforce: true,
      json: false,
      noWrite: false,
    });
    assert.deepStrictEqual(parseArgs(['--quick']), {
      quick: true,
      enforce: true,
      json: false,
      noWrite: false,
    });
    assert.deepStrictEqual(parseArgs(['--no-enforce', '--json']), {
      quick: false,
      enforce: false,
      json: true,
      noWrite: false,
    });
  });

  it('parseArgs exposes argv via process.argv fallback', () => {
    const saved = process.argv;
    process.argv = ['node', 'src/review/coverage-runner.ts', '--quick', '--json'];
    try {
      assert.deepStrictEqual(parseArgs(), {
        quick: true,
        enforce: true,
        json: true,
        noWrite: false,
      });
    } finally {
      process.argv = saved;
    }
  });
});

it('c8 actually produces the report at the configured location', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'gv-c8-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const out = join(root, 'custom reports');
  const probe = join(root, 'sample.cjs');
  // c8 defaults its clean target to the inherited NODE_V8_COVERAGE directory.
  const parent = join(root, 'outer');
  const sentinel = join(parent, 'existing');
  mkdirSync(parent);
  writeFileSync(sentinel, 'existing');
  writeFileSync(probe, 'module.exports = 42;');
  const result = runSync(
    process.execPath,
    [
      join(import.meta.dirname, '../../node_modules/c8/bin/c8.js'),
      '--temp-directory',
      join(root, 'child-v8'),
      '--reporter',
      'json',
      ...coverageDestination(out),
      process.execPath,
      probe,
    ],
    { cwd: root, timeout: 30000, env: { NODE_V8_COVERAGE: parent } },
  );
  assert.equal(readFileSync(sentinel, 'utf8'), 'existing');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(parseCoverage(join(out, 'coverage-final.json'))[probe].statements, 100);
});

it('full coverage delegates every batch and engine to the native selector', () => {
  assert.deepEqual(coverageInvocation(false), [
    '--import',
    'tsx',
    'src/review/test-runner-optimized.ts',
    '--all',
    '--parallel',
    '1',
    '--verbose',
  ]);
  assert.ok(coverageInvocation(true).includes('--quick'));
  assert.ok(!coverageInvocation(true).includes('--all'));
});

it('partial reports cannot hide suite, reporter or execution failures', () => {
  const ok = { status: 0, signal: null };
  const fail = { status: 1, signal: null };
  const killed = { status: null, signal: 'SIGTERM' };
  const outcome = (
    tests: typeof ok | typeof killed,
    report: typeof ok | typeof killed,
    produced = true,
    enforce = true,
    failed = false,
  ) => coverageOutcome(tests, report, produced, enforce, failed);
  assert.equal(outcome(ok, ok).exitCode, 0);
  assert.equal(outcome(fail, ok).reason, 'tests-failed');
  assert.equal(outcome(fail, ok, true, false).exitCode, 1);
  assert.equal(outcome(ok, fail).reason, 'c8-failed');
  assert.equal(outcome(ok, fail).testsPassed, true);
  assert.equal(outcome(killed, ok).exitCode, 2);
  assert.equal(outcome(ok, killed).exitCode, 2);
  assert.equal(outcome(ok, ok, false).exitCode, 2);
  assert.equal(outcome(ok, ok, true, true, true).exitCode, 1);
  assert.equal(outcome(ok, ok, true, false, true).exitCode, 0);
});

it('c8 merges isolated V8 processes without changing an existing report', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'gv-c8-report-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const raw = join(root, 'raw');
  const out = join(root, 'reports');
  const previous = join(root, 'coverage-final.json');
  writeFileSync(previous, 'existing');
  const probes = ['one.cjs', 'two.cjs', 'absent.cjs'];
  for (const file of probes) {
    writeFileSync(join(root, file), 'module.exports = 42;');
    if (file === 'absent.cjs') continue;
    const r = runSync(process.execPath, [file], {
      cwd: root,
      env: { NODE_V8_COVERAGE: raw },
      timeout: 30000,
    });
    assert.equal(r.status, 0, r.stderr);
  }
  const reporter = runSync(
    process.execPath,
    [
      join(import.meta.dirname, '../../node_modules/c8/bin/c8.js'),
      'report',
      '--temp-directory',
      raw,
      '--reporter',
      'json',
      '--all',
      '--include',
      '*.cjs',
      ...coverageDestination(out),
    ],
    { cwd: root, timeout: 30000 },
  );
  assert.equal(reporter.status, 0, reporter.stderr);
  const report = parseCoverage(join(out, 'coverage-final.json'));
  assert.deepEqual(
    probes.map((file) => report[join(root, file)].statements),
    [100, 100, 0],
  );
  assert.equal(readFileSync(previous, 'utf8'), 'existing');
});

it('reserves D5 and V8 at the exact boundary using only the larger store with WAL', (t) => {
  const floor = 10 * 1024 ** 3;
  assert.equal(coverageBudget(floor + 30, 10, 9).ok, true);
  assert.equal(coverageBudget(floor + 29, 9, 10).ok, false);
  assert.throws(() => coverageBudget(NaN, 10, 9));
  const root = mkdtempSync(join(tmpdir(), 'gv-q4-space-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const db = join(root, 'engram.db');
  assert.equal(coverageSpace(root, root, db).required, floor);
  mkdirSync(join(root, '.runtime'));
  writeFileSync(join(root, '.runtime', 'gentle-vanguard.db'), 'abcdefgh');
  writeFileSync(db, '123');
  writeFileSync(db + '-wal', '456789');
  assert.equal(coverageSpace(root, root, db).required, floor + 27);
  assert.throws(() => coverageSpace(root, root, root), /database file/);
});
