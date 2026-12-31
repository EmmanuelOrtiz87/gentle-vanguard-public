#!/usr/bin/env node

/**
 * Coverage Runner — TypeScript code coverage with threshold enforcement.
 *
 * Runs the full test suite under c8 (V8 coverage), enforces the thresholds
 * declared in `tests/coverage-config.json`, and produces text/lcov/html
 * reports. Replaces the old `npm run coverage` that only covered 2 JS files.
 *
 * Usage:
 *   npx tsx src/review/coverage-runner.ts                 # full suite + thresholds
 *   npx tsx src/review/coverage-runner.ts --quick         # core suites only
 *   npx tsx src/review/coverage-runner.ts --no-enforce    # report without failing
 *   npx tsx src/review/coverage-runner.ts --json          # JSON summary to stdout
 */

import { tmpdir } from 'node:os';
import { spawnSync } from 'child_process';
import { resolveEngramDbPath } from '../knowledge/engram-paths.js';
import {
  lstatSync,
  statfsSync,
  existsSync,
  statSync,
  mkdtempSync,
  mkdirSync,
  writeFileSync,
} from 'fs';
import { resolve, dirname, relative } from 'path';
import { fileURLToPath } from 'url';
import { readJsonOrThrow } from '../core/json-io.js';
import { loadConfigFile } from '../core/config-loader.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..', '..');

interface Thresholds {
  lines: number;
  functions: number;
  branches: number;
  statements: number;
}

interface CoverageTarget {
  name: string;
  threshold: number;
  tests: string[];
  source: string[];
}

interface CoverageConfig {
  minimumCoverage: number;
  thresholds: Thresholds;
  coverageTargets: CoverageTarget[];
  include: string[];
  exclude: string[];
  outputDir: string;
  reportFormats: string[];
}

const DEFAULT_CONFIG: CoverageConfig = {
  minimumCoverage: 30,
  thresholds: { lines: 30, functions: 30, branches: 25, statements: 30 },
  coverageTargets: [],
  include: ['src/**/*.ts'],
  exclude: ['**/*.test.ts', '**/*.d.ts', '**/node_modules/**'],
  outputDir: 'coverage',
  reportFormats: ['text', 'lcov', 'html'],
};

interface ParseOptions {
  quick: boolean;
  enforce: boolean;
  json: boolean;
  noWrite: boolean;
}

function parseArgs(args?: string[]): ParseOptions {
  const argv = args ?? process.argv.slice(2);
  return {
    quick: argv.includes('--quick'),
    enforce: !argv.includes('--no-enforce'),
    json: argv.includes('--json'),
    noWrite: argv.includes('--no-write'),
  };
}

function loadConfig(): CoverageConfig {
  const result = loadConfigFile<Partial<CoverageConfig>>('coverage-config', {
    dir: resolve(ROOT, 'tests'),
    defaults: DEFAULT_CONFIG,
    validate: false,
  });
  const raw = result.data;
  if (result.warnings.length > 0) console.warn(result.warnings[0]);
  return {
    ...DEFAULT_CONFIG,
    ...raw,
    thresholds: { ...DEFAULT_CONFIG.thresholds, ...(raw.thresholds ?? {}) },
    coverageTargets: raw.coverageTargets ?? [],
    include: raw.include ?? DEFAULT_CONFIG.include,
    exclude: [...(raw.exclude ?? DEFAULT_CONFIG.exclude), '**/*.test.ts', '**/*.d.ts'],
    outputDir: raw.outputDir ?? 'coverage',
    reportFormats: raw.reportFormats ?? ['text', 'lcov', 'html'],
  };
}

interface FileCoverage {
  path: string;
  all: boolean;
  statementMap: Record<string, { start: { line: number }; end: { line: number } }>;
  s: Record<string, number>;
  branchMap: Record<string, { loc?: { line: number }; locations: { line: number }[] }>;
  b: Record<string, number[]>;
  fnMap: Record<string, { loc: { line: number }; name: string }>;
  f: Record<string, number>;
}

function pct(covered: number, found: number): number {
  return found === 0 ? 100 : (covered / found) * 100;
}

/** Normalize raw V8 coverage (c8 coverage-final.json) into per-file %. */
function parseCoverage(
  file: string,
): Record<string, { lines: number; functions: number; branches: number; statements: number }> {
  const raw = readJsonOrThrow<Record<string, FileCoverage>>(file);
  const out: Record<
    string,
    { lines: number; functions: number; branches: number; statements: number }
  > = {};
  for (const [absPath, fc] of Object.entries(raw)) {
    const stmtTotal = Object.keys(fc.s).length;
    const stmtCovered = Object.values(fc.s).filter((v) => v > 0).length;
    const fnTotal = Object.keys(fc.f).length;
    const fnCovered = Object.values(fc.f).filter((v) => v > 0).length;
    // Branch coverage: count each location as a branch
    let branchTotal = 0;
    let branchCovered = 0;
    for (const [id, hits] of Object.entries(fc.b)) {
      const locations = fc.branchMap[id]?.locations?.length ?? 1;
      for (let i = 0; i < locations; i++) {
        branchTotal++;
        if ((hits[i] ?? 0) > 0) branchCovered++;
      }
    }
    // Line coverage: unique lines touched by executed statements
    const lineSet = new Set<number>();
    const lineCovered = new Set<number>();
    for (const [sid, hits] of Object.entries(fc.s)) {
      const line = fc.statementMap[sid]?.start?.line;
      if (line === undefined) continue;
      lineSet.add(line);
      if (hits > 0) lineCovered.add(line);
    }
    out[absPath] = {
      lines: pct(lineCovered.size, lineSet.size),
      functions: pct(fnCovered, fnTotal),
      branches: pct(branchCovered, branchTotal),
      statements: stmtTotal ? pct(stmtCovered, stmtTotal) : 0,
    };
  }
  return out;
}

interface SuiteResult {
  name: string;
  passed: boolean;
  stmts: number;
  lines: number;
  funcs: number;
  branches: number;
  path: string;
  reason?: string;
}

export function missingSources(targets: CoverageTarget[], root = ROOT) {
  return targets.flatMap((t) =>
    t.source.length === 0
      ? [t.name]
      : t.source.filter(
          (source) => !statSync(resolve(root, source), { throwIfNoEntry: false })?.isFile(),
        ),
  );
}

export function targetResults(
  targets: CoverageTarget[],
  coverage: ReturnType<typeof parseCoverage>,
  root = ROOT,
): SuiteResult[] {
  return targets.flatMap((t) =>
    t.source.map((path) => {
      const fc = coverage[resolve(root, path)];
      return {
        name: fc ? t.name : t.name + ' (not loaded)',
        passed: !!fc && fc.statements >= t.threshold,
        stmts: fc?.statements ?? 0,
        lines: fc?.lines ?? 0,
        funcs: fc?.functions ?? 0,
        branches: fc?.branches ?? 0,
        path,
        reason: !fc ? 'missing-coverage' : fc.statements < t.threshold ? 'below-threshold' : 'ok',
      };
    }),
  );
}

export function coverageDestination(outDir: string) {
  return ['--reports-dir', outDir];
}

export function coverageInvocation(quick: boolean) {
  return [
    '--import',
    'tsx',
    'src/review/test-runner-optimized.ts',
    quick ? '--quick' : '--all',
    '--parallel',
    '1',
    '--verbose',
  ];
}

type Outcome = { status: number | null; error?: Error; signal: string | null };
export function coverageOutcome(
  tests: Outcome,
  report: Outcome,
  produced: boolean,
  enforce: boolean,
  failed: boolean,
) {
  const testsPassed = tests.status === 0 && !tests.error && !tests.signal;
  const interrupted =
    tests.error ||
    tests.signal ||
    tests.status === null ||
    report.error ||
    report.signal ||
    report.status === null;
  const reason = interrupted
    ? 'execution-error'
    : !produced
      ? 'missing-report'
      : !testsPassed
        ? 'tests-failed'
        : report.status !== 0
          ? 'c8-failed'
          : failed
            ? 'coverage-failed'
            : enforce
              ? 'ok'
              : 'informational';
  return {
    testsPassed,
    reason,
    exitCode:
      interrupted || !produced
        ? 2
        : !testsPassed || report.status !== 0 || (enforce && failed)
          ? 1
          : 0,
  };
}

// Same D5 reserve as continuity-backup, plus the full V8 run on the temporary volume.
export function coverageBudget(available: number, engramBytes: number, nexusBytes: number) {
  const required = 10 * 1024 ** 3 + 3 * Math.max(engramBytes, nexusBytes);
  if (
    ![available, engramBytes, nexusBytes, required].every((n) => Number.isSafeInteger(n) && n >= 0)
  )
    throw Error('Invalid storage measurement');
  return { available, required, ok: available >= required };
}
export function coverageSpace(root: string, temporary: string, engram: string) {
  const size = (p: string) => {
    const st = lstatSync(p, { throwIfNoEntry: false });
    if (!st) return 0;
    if (!st.isFile()) throw Error('Expected local database file');
    return st.size;
  };
  const database = (p: string) => size(p) + size(p + '-wal');
  const fs = statfsSync(temporary);
  return coverageBudget(
    fs.bavail * fs.bsize,
    database(engram),
    database(resolve(root, '.runtime', 'gentle-vanguard.db')),
  );
}

function main(): void {
  const options = parseArgs();
  const config = loadConfig();
  const missing = missingSources(config.coverageTargets);
  if (missing.length || !config.coverageTargets.length) {
    const failure = { status: 'FAIL', reason: 'missing-source', missing };
    process.stderr.write('Cannot verify coverage targets: ' + missing.join(', ') + '\n');
    if (options.json) process.stdout.write(JSON.stringify(failure) + '\n');
    process.exitCode = 2;
    return;
  }

  if (!options.quick) {
    const budget = coverageSpace(ROOT, tmpdir(), resolveEngramDbPath());
    if (!budget.ok) {
      const failure = {
        status: 'FAIL',
        reason: 'insufficient-coverage-space',
        exitStatus: 2,
        ...budget,
      };
      process.stderr.write(
        'Coverage stopped before writing traces to preserve D5. Required ' +
          budget.required +
          ' bytes, available ' +
          budget.available +
          ' bytes.\n',
      );
      if (options.json) process.stdout.write(JSON.stringify(failure) + '\n');
      process.exitCode = 2;
      return;
    }
  }
  // c8 normally cleans the destination and its V8 temp directory. Never share either between runs.
  const outDir = mkdtempSync(resolve(tmpdir(), 'gv-coverage-'));
  const rawDir = resolve(outDir, 'v8');
  mkdirSync(rawDir);
  process.stderr.write('Coverage directory: ' + outDir + '\n');

  const reporterArgs = config.reportFormats.flatMap((r) => ['--reporter', r]);
  const includeArgs = config.include.flatMap((inc) => ['--include', inc]);
  const excludeArgs = config.exclude.flatMap((exc) => ['--exclude', exc]);

  // Native c8 aggregate threshold enforcement (exits 1 when below).
  // Quick mode is informational (config/workflow tests only — src is barely loaded),
  // so aggregate enforcement is skipped there; per-target still reported.
  const enforceAggregate = options.enforce && !options.quick;
  const checkArgs = enforceAggregate
    ? [
        ...['--check-coverage'],
        ...['--lines', String(config.thresholds.lines)],
        ...['--functions', String(config.thresholds.functions)],
        ...['--branches', String(config.thresholds.branches)],
        ...['--statements', String(config.thresholds.statements)],
      ]
    : [];

  const c8Args = [
    ...(options.quick ? [] : ['--all', '--src', 'src', '--src', 'scripts']),
    ...reporterArgs,
    ...['--reporter', 'json'],
    ...coverageDestination(outDir),
    ...includeArgs,
    ...excludeArgs,
    ...checkArgs,
  ];

  // Run c8 via its JS entry with NO shell: prevents POSIX glob expansion of
  // include/exclude patterns and Windows cmd quoting issues. Absolute paths
  // for node/tsx remove any PATH or .cmd-shim dependency.
  const c8Entry = resolve(ROOT, 'node_modules', 'c8', 'bin', 'c8.js');

  // Reserve stdout for machine consumers in --json mode.
  const log = options.json ? process.stderr : process.stdout;
  const startTime = Date.now();
  // A runner failure must stay visible even if c8 produces a valid partial report.
  const tests = spawnSync(process.execPath, coverageInvocation(options.quick), {
    cwd: ROOT,
    stdio: options.json ? ['inherit', 2, 2] : 'inherit',
    windowsHide: true,
    env: { ...process.env, NODE_V8_COVERAGE: rawDir },
  });
  const result = spawnSync(
    process.execPath,
    [c8Entry, 'report', '--temp-directory', rawDir, ...c8Args],
    {
      cwd: ROOT,
      stdio: options.json ? ['inherit', 2, 2] : 'inherit',
      windowsHide: true,
    },
  );
  const duration = ((Date.now() - startTime) / 1000).toFixed(1);

  const coverageFile = resolve(outDir, 'coverage-final.json');
  const hasCoverage = existsSync(coverageFile);

  const suites: SuiteResult[] = [];
  let enforceFailed = false;

  if (hasCoverage) {
    const fileCoverage = parseCoverage(coverageFile);

    // Aggregate per top-level dir (src/) and per file for reporting
    const srcPrefix = resolve(ROOT, 'src');
    const agg = {
      lines: [0, 0] as [number, number],
      funcs: [0, 0] as [number, number],
      branches: [0, 0] as [number, number],
      stmts: [0, 0] as [number, number],
    };

    const raw = readJsonOrThrow<Record<string, FileCoverage>>(coverageFile);
    for (const [absPath, fc] of Object.entries(raw)) {
      if (!absPath.replace(/\\/g, '/').startsWith(srcPrefix.replace(/\\/g, '/'))) continue;
      agg.stmts[0] += Object.values(fc.s).filter((v) => v > 0).length;
      agg.stmts[1] += Object.keys(fc.s).length;
      const lineSet = new Set<number>();
      const lineCovered = new Set<number>();
      for (const [sid, hits] of Object.entries(fc.s)) {
        const line = fc.statementMap[sid]?.start?.line;
        if (line === undefined) continue;
        lineSet.add(line);
        if (hits > 0) lineCovered.add(line);
      }
      agg.lines[0] += lineCovered.size;
      agg.lines[1] += lineSet.size;
      agg.funcs[0] += Object.values(fc.f).filter((v) => v > 0).length;
      agg.funcs[1] += Object.keys(fc.f).length;
      for (const [id, hits] of Object.entries(fc.b)) {
        const locations = fc.branchMap[id]?.locations?.length ?? 1;
        for (let i = 0; i < locations; i++) {
          agg.branches[1]++;
          if ((hits[i] ?? 0) > 0) agg.branches[0]++;
        }
      }
    }

    const totals = {
      stmts: pct(agg.stmts[0], agg.stmts[1]),
      lines: pct(agg.lines[0], agg.lines[1]),
      funcs: pct(agg.funcs[0], agg.funcs[1]),
      branches: pct(agg.branches[0], agg.branches[1]),
    };

    suites.push({
      name: 'src/ (aggregate)',
      passed:
        totals.lines >= config.thresholds.lines &&
        totals.funcs >= config.thresholds.functions &&
        totals.branches >= config.thresholds.branches &&
        totals.stmts >= config.thresholds.statements,
      stmts: totals.stmts,
      lines: totals.lines,
      funcs: totals.funcs,
      branches: totals.branches,
      path: 'src',
    });

    // A quick run may skip modules. Never mark those modules as measured.
    for (const row of targetResults(config.coverageTargets, fileCoverage)) {
      suites.push(row);
      if (!row.passed) {
        process.stderr.write(row.path + ': ' + row.reason + '\n');
        if (options.enforce && (!options.quick || row.reason !== 'missing-coverage'))
          enforceFailed = true;
      }
    }

    // Manual aggregate check only in full mode (quick mode is informational —
    // config/workflow tests barely load src, so the aggregate is not representative).
    if (options.enforce && !options.quick && !suites[0]?.passed) {
      enforceFailed = true;
      log.write(
        `⚠ Aggregate coverage below threshold: lines ${totals.lines.toFixed(1)}% (req ${config.thresholds.lines}%), ` +
          `functions ${totals.funcs.toFixed(1)}% (req ${config.thresholds.functions}%), ` +
          `branches ${totals.branches.toFixed(1)}% (req ${config.thresholds.branches}%), ` +
          `statements ${totals.stmts.toFixed(1)}% (req ${config.thresholds.statements}%)\n`,
      );
    }
  } else {
    log.write(`⚠ No coverage data produced (c8 exited with status ${result.status})\n`);
    if (options.enforce) enforceFailed = true;
  }

  // Summary table
  log.write(`\n┌────────────────────────────────────────────────────────┐\n`);
  log.write(`│  COVERAGE SUMMARY (${duration}s)                            │\n`);
  log.write(`├────────────────────────────────────────────────────────┤\n`);
  log.write(`│  Target                     Stmts   Lines   Funcs  Branch │\n`);
  log.write(`├────────────────────────────────────────────────────────┤\n`);
  for (const s of suites) {
    log.write(
      `│  ${s.name.padEnd(26)} ${s.stmts.toFixed(1).padStart(5)}% ${s.lines.toFixed(1).padStart(6)}% ${s.funcs.toFixed(1).padStart(6)}% ${s.branches.toFixed(1).padStart(6)}%  ${s.passed ? '✓' : '✗'}\n`,
    );
  }
  log.write(`└────────────────────────────────────────────────────────┘\n`);

  // JSON summary
  const outcome = coverageOutcome(tests, result, hasCoverage, options.enforce, enforceFailed);
  const summary = {
    duration,
    exitStatus: outcome.exitCode,
    testStatus: tests.status,
    testSignal: tests.signal,
    c8Status: result.status,
    signal: result.signal,
    durationMs: Date.now() - startTime,
    ...outcome,
    mode: options.quick ? 'quick' : 'all',
    enforceAggregate,
    coverageProduced: hasCoverage,
    thresholds: config.thresholds,
    targets: suites.map((s) => ({
      name: s.name,
      path: s.path,
      reason: s.reason,
      statements: +s.stmts.toFixed(1),
      lines: +s.lines.toFixed(1),
      functions: +s.funcs.toFixed(1),
      branches: +s.branches.toFixed(1),
      passed: s.passed,
    })),
    reportDir: outDir,
  };

  if (options.json) {
    process.stdout.write(`\n${JSON.stringify(summary, null, 2)}\n`);
  } else if (!options.noWrite) {
    const reportPath = resolve(outDir, 'coverage-summary.json');
    mkdirSync(dirname(reportPath), { recursive: true });
    writeFileSync(reportPath, JSON.stringify(summary, null, 2));
    process.stdout.write(`\nSummary written to ${relative(ROOT, reportPath)}\n`);
  } else {
    process.stdout.write(`\nSummary validated (--no-write, file untouched)\n`);
  }

  process.exitCode = outcome.exitCode;
}

// Guard: only run main when invoked directly (not when imported by tests)
const isDirectRun = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectRun) {
  try {
    main();
  } catch (error) {
    process.stderr.write('Coverage unavailable: ' + String(error) + '\n');
    if (parseArgs().json)
      process.stdout.write(
        JSON.stringify({ status: 'FAIL', reason: 'coverage-unavailable' }) + '\n',
      );
    process.exitCode = 2;
  }
}

// Exports for unit testing
export { pct, parseCoverage, loadConfig, parseArgs, DEFAULT_CONFIG };
