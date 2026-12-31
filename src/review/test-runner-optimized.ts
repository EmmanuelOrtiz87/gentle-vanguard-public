#!/usr/bin/env node

/** node --import tsx src/review/test-runner-optimized.ts [--all] [--quick] [--verbose] [--parallel 4] */
import { run, runNpxTsx } from '../core/run-command.js';
import { mkdtempSync, rmSync } from 'node:fs';
import * as os from 'node:os';
import { join } from 'node:path';
import { discoverSuites, type Suite } from './test-suite-discovery.js';

interface RunOptions {
  all: boolean;
  quick: boolean;
  verbose: boolean;
  parallel: number;
}

interface SuiteResult {
  name: string;
  passed: boolean;
  output: string;
  duration: number;
}

function parseArgs(): RunOptions {
  const args = process.argv.slice(2);
  const parallelArg = args.find((_, i) => args[i - 1] === '--parallel');
  return {
    all: args.includes('--all') || args.includes('-a'),
    quick: args.includes('--quick') || args.includes('-q'),
    verbose: args.includes('--verbose') || args.includes('-v'),
    parallel: Math.max(1, Math.min(parseInt(parallelArg || '4', 10) || 1, os.cpus().length)),
  };
}

function runSuite(
  suite: Suite,
  verbose: boolean,
  env: NodeJS.ProcessEnv,
): Promise<{ name: string; passed: boolean; output: string; duration: number }> {
  return new Promise((resolve) => {
    const startTime = Date.now();
    const label = `[${suite.name}]`;
    const runtimeDir = mkdtempSync(join(os.tmpdir(), 'gentle-vanguard-test-'));

    const options = { env: { ...env, GENTLE_VANGUARD_DB_DIR: runtimeDir } };
    const child =
      suite.engine === 'node'
        ? runNpxTsx('--test', ['--test-concurrency=4', ...suite.files], options)
        : run(
            process.execPath,
            [
              'node_modules/vitest/vitest.mjs',
              'run',
              ...(suite.config ? ['--config', suite.config] : ['--maxWorkers=4']),
              ...suite.files,
            ],
            options,
          );

    let output = '';
    child.stdout?.on('data', (data) => {
      output += data.toString();
    });
    child.stderr?.on('data', (data) => {
      output += data.toString();
    });
    child.on('error', (error) => {
      output += `\nRunner error: ${error.message}\n`;
    });

    let timedOut = false;
    const timeout = setTimeout(() => {
      timedOut = true;
      output += `\nTIMEOUT: Test exceeded ${suite.timeout}ms\n`;
      child.kill('SIGTERM');
    }, suite.timeout);

    child.on('close', (code) => {
      clearTimeout(timeout);
      const duration = Date.now() - startTime;
      const passed = !timedOut && code === 0;
      rmSync(runtimeDir, { recursive: true, force: true, maxRetries: 3 });

      if (verbose) {
        process.stdout.write(`${label} ${passed ? '✓ PASS' : '✗ FAIL'} (${duration}ms)\n`);
      }

      const diagnostic = passed
        ? ''
        : `\nExit code: ${code ?? 'null'}\nSignal: ${child.signalCode ?? 'none'}\nRuntime directory: ${runtimeDir}`;
      resolve({ name: suite.name, passed, output: output + diagnostic, duration });
    });
  });
}

async function runParallel(
  suites: Suite[],
  options: RunOptions,
  progressPrefix: string,
  env: NodeJS.ProcessEnv,
): Promise<{ passed: number; failed: number; results: SuiteResult[] }> {
  const results: SuiteResult[] = [];
  let passed = 0;
  let failed = 0;
  let completed = 0;

  const queue = [...suites];
  // Trackable promises with completion status
  interface TrackablePromise extends Promise<void> {
    isCompleted: boolean;
  }

  function makeTrackable(promise: Promise<void>): TrackablePromise {
    const trackable = promise.finally(() => {
      (trackable as TrackablePromise).isCompleted = true;
    }) as TrackablePromise;
    trackable.isCompleted = false;
    return trackable;
  }

  const running: TrackablePromise[] = [];
  const activeGroups = new Set<string>();

  function canStart(suite: Suite): boolean {
    return !suite.exclusiveGroup || !activeGroups.has(suite.exclusiveGroup);
  }

  function startableSuiteIndex(): number {
    return queue.findIndex(canStart);
  }

  while (queue.length > 0 || running.length > 0) {
    // Start new tasks up to parallel limit
    while (running.length < options.parallel && queue.length > 0) {
      const index = startableSuiteIndex();
      if (index === -1) break;
      const suite = queue.splice(index, 1)[0];
      if (suite.exclusiveGroup) activeGroups.add(suite.exclusiveGroup);
      const promise = runSuite(suite, options.verbose, env).then((result) => {
        results.push(result);
        completed++;

        if (result.passed) {
          passed++;
        } else {
          failed++;
          if (options.verbose) {
            const lines = result.output.split('\n').slice(-5).join('\n');
            process.stdout.write(`  ⚠ ${result.name}: ${lines}\n`);
          }
        }

        if (!options.verbose) {
          process.stdout.write(
            `\r${progressPrefix} ${completed}/${suites.length} (${passed}✓ ${failed}✗)`,
          );
        }
        if (suite.exclusiveGroup) activeGroups.delete(suite.exclusiveGroup);
      });
      running.push(makeTrackable(promise));
    }

    // Wait for at least one to complete
    if (running.length > 0) {
      await Promise.race(running);
      // Allow event loop to process completed promises
      await new Promise((resolve) => setImmediate(resolve));
      // Remove completed promises
      for (let i = running.length - 1; i >= 0; i--) {
        if (running[i].isCompleted) {
          // eslint-disable-next-line @typescript-eslint/no-floating-promises
          running.splice(i, 1);
        }
      }
    }
  }

  if (!options.verbose) {
    process.stdout.write('\n');
  }

  return { passed, failed, results };
}

async function main(): Promise<void> {
  const options = parseArgs();

  const suitesToRun = discoverSuites(options);
  if (options.quick) process.stdout.write('⚡ QUICK MODE: Running only critical tests\n\n');
  if (options.all && !options.quick) {
    const count = suitesToRun.reduce((sum, suite) => sum + suite.files.length, 0);
    process.stdout.write(`--all selected ${count} unique test files under tests/\n`);
  }

  process.stdout.write(`┌────────────────────────────────────────────────┐\n`);
  process.stdout.write(`│  TEST RUNNER OPTIMIZED v2                        │\n`);
  process.stdout.write(
    `│  ${String(suitesToRun.length).padStart(3)} suites | ${options.parallel} parallel | ${options.quick ? 'QUICK' : 'FULL'} mode        │\n`,
  );
  process.stdout.write(`└────────────────────────────────────────────────┘\n\n`);

  const startTime = Date.now();
  const { passed, failed, results } = await runParallel(
    suitesToRun,
    options,
    'Running:',
    process.env,
  );
  const totalDuration = Date.now() - startTime;

  // Summary
  process.stdout.write(`\n┌────────────────────────────────────────────────┐\n`);
  process.stdout.write(
    `│  RESULT: ${passed} passed, ${failed} failed | ${(totalDuration / 1000).toFixed(1)}s           │\n`,
  );
  process.stdout.write(`└────────────────────────────────────────────────┘\n`);

  // Show slow tests
  const slowThreshold = 30_000; // 30 seconds
  const slowTests = results.filter((r) => r.duration > slowThreshold);
  if (slowTests.length > 0) {
    process.stdout.write(`\n⚠ Slow tests (>30s):\n`);
    slowTests.forEach((r) => {
      process.stdout.write(`  - ${r.name}: ${(r.duration / 1000).toFixed(1)}s\n`);
    });
  }

  // Show failed suite output (observability: CI must reveal WHICH test failed)
  const failedResults = results.filter((r) => !r.passed);
  if (failedResults.length > 0) {
    process.stdout.write(`\n🔴 FAILED SUITES — full output:\n`);
    failedResults.forEach((r) => {
      process.stdout.write(
        `\n========== ${r.name} (${(r.duration / 1000).toFixed(1)}s) ==========\n`,
      );
      process.stdout.write(`${r.output || '(no output captured)'}\n`);
      process.stdout.write(`========== end ${r.name} ==========\n`);
    });
  }

  // Recommendations
  if (options.all && failed > 0) {
    process.stdout.write(`\n💡 Try running without --all for faster execution\n`);
  }
  if (!options.quick && failed === 0) {
    process.stdout.write(`\n💡 For CI/CD, try --quick flag for 2x faster runs\n`);
  }

  process.exit(failed > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error('[FATAL]', err);
  process.exit(1);
});
