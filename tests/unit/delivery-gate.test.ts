import { runNpxTsxSync } from '../../src/core/run-command.ts';
import { pathToFileURL } from 'node:url';
import childProcess from 'node:child_process';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import type { TestContext } from 'node:test';
import { describe, it } from 'node:test';
import { strict as assert } from 'node:assert';
import { runDeliveryGate, runDeliveryGateCli } from '../../src/delivery/gate.ts';
import { validateGate } from '../../src/rdd/rdd-gates.ts';

describe('delivery release gate', () => {
  it('invokes the RDD release validator with its positional gate argument', async () => {
    // A real reviewed receipt can exist locally. Compare with the validator
    // instead of assuming every developer's current receipt must be invalid.
    const expected = validateGate('release');
    const report = await runDeliveryGate({
      stage: 'release',
      only: 'rdd-release-gate',
      quiet: true,
    });
    const [check] = report.checks;

    assert.equal(check.name, 'rdd-release-gate');
    assert.equal(check.status, expected.valid ? 'pass' : 'fail');
    assert.equal(check.exitCode, expected.valid ? 0 : 1);
    if (!expected.valid) {
      assert.ok(
        expected.errors.some((error) => check.detail.includes(error)),
        check.detail,
      );
    }
    assert.doesNotMatch(check.detail, /Unknown gate: --stage/);
  });
});

function captureLaunches(t: TestContext) {
  const calls: [string, string[], childProcess.SpawnSyncOptions][] = [];
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
  t.mock.method(
    childProcess,
    'spawnSync',
    (exe: string, args: string[], options: childProcess.SpawnSyncOptions) => {
      calls.push([exe, args, options]);
      return { status: 0, stdout: '', stderr: '' };
    },
  );
  syncBuiltinESMExports();
  return calls;
}

it('runs all eleven migrated checks directly with their original arguments and limits', async (t) => {
  const cases = [
    ['pre-commit', 'json-lint', 60, 'src/tools/json-lint.ts'],
    ['pre-commit', 'workflow-lint', 60, 'src/review/workflow-lint.ts', '.github/workflows'],
    ['pre-commit', 'lockfile-lint', 60, 'src/infrastructure/lockfile-lint-pre-commit.ts'],
    [
      'pre-commit',
      'secret-scanner',
      120,
      'src/security/secret-scanner-cli.ts',
      '--scan',
      '.',
      '--redact',
    ],
    [
      'pre-push',
      'npm-audit',
      120,
      'src/infrastructure/npm-audit-pre-push.ts',
      '--AuditLevel',
      'moderate',
    ],
    ['pre-pr', 'scan-secrets', 120, 'src/security/secret-scanner-cli.ts', '--scan', '.'],
    ['pre-pr', 'workflow-lint', 60, 'src/review/workflow-lint.ts', '.github/workflows'],
    [
      'pre-pr',
      'sbom-generate',
      120,
      'src/security/generate-sbom.ts',
      '--output',
      'sbom.json',
      '--format',
      'json',
    ],
    [
      'pre-pr',
      'container-scan',
      180,
      'src/security/container-scan.ts',
      'scan',
      '--fail-on',
      'high',
      '--json',
    ],
    [
      'release',
      'publication-gate-check',
      30,
      'src/review/publication-gates.ts',
      '--check',
      'release',
    ],
    ['release', 'rdd-release-gate', 60, 'src/rdd/rdd-gates.ts', 'validate', 'release'],
  ] as const;
  const calls = captureLaunches(t);
  for (const [stage, only, seconds, ...argv] of cases) {
    const report = await runDeliveryGate({ stage, only, quiet: true });
    assert.equal(report.passed, true);
    assert.equal(calls.length, 1);
    const [exe, args, options] = calls.pop()!;
    assert.equal(exe, process.execPath);
    assert.deepEqual(args, [
      '--import',
      pathToFileURL(
        createRequire(new URL('../../src/core/run-command.ts', import.meta.url)).resolve('tsx'),
      ).href,
      ...argv,
    ]);
    assert.equal(options.timeout, seconds * 1000);
    assert.equal(options.shell, false);
    assert.equal(options.windowsHide, true);
  }
});

it('blocks empty, unknown and mismatched selections without starting checks', async (t) => {
  const calls = captureLaunches(t);
  for (const selection of [
    { stage: 'release', only: 'fixture-unknown' },
    { stage: 'release', only: 'json-lint' },
    { stage: 'release', only: '' },
    { stage: 'release', only: '  ' },
    { stage: 'all' },
  ] as const) {
    const report = await runDeliveryGate({ ...selection, quiet: true, force: true });
    assert.deepEqual(report.checks, []);
    assert.equal(report.passed, false);
    assert.equal(report.blocked, true);
    assert.equal(report.degraded, false);
    assert.match(report.summary, /^BLOCKED: .*no matching checks/i);
  }
  assert.equal(calls.length, 0);
});

it('rejects malformed CLI selections before spawning', async (t) => {
  const calls = captureLaunches(t);
  t.mock.method(console, 'error', () => {});
  for (const args of [
    ['--stage'],
    ['--only'],
    ['--only', '--json'],
    ['--stage', 'release-clean', '--only', 'x'],
    ['--list', '--only', 'x'],
    ['--stage', 'release', '--stage', 'pre-pr'],
    ['--only', 'x', '--only', 'y'],
    ['--onyl', 'x'],
  ]) {
    assert.equal(await runDeliveryGateCli(args, true), 2, args.join(' '));
  }
  assert.equal(calls.length, 0);
});
it('returns a blocked JSON report for unknown checks', () => {
  const invoke = (...args: string[]) =>
    runNpxTsxSync('src/delivery/gate.ts', args, { timeout: 10000 });
  const result = invoke('--stage', 'release', '--only', 'fixture-unknown', '--json');
  assert.equal(result.status, 1);
  assert.equal(JSON.parse(result.stdout).blocked, true);
  assert.match(invoke('--list').stdout, /rdd-release-gate/);
});

it('keeps the full release stage when the filter is omitted', async (t) => {
  const calls = captureLaunches(t);
  assert.equal(await runDeliveryGateCli(['--stage', 'release', '--quiet']), 0);
  assert.equal(calls.length, 4);
});
it('validates the delivery subcommand through the same parser', () => {
  const invoke = (...args: string[]) =>
    runNpxTsxSync('src/delivery/cli.ts', ['gate', ...args], { timeout: 10000 });
  assert.equal(invoke('--only').status, 2);
  assert.equal(invoke('--stage', 'release-clean').status, 2);
  const result = invoke('--stage', 'release', '--only', 'fixture-unknown', '--json');
  assert.equal(result.status, 1);
  assert.equal(JSON.parse(result.stdout).blocked, true);
  assert.match(invoke('--list').stdout, /rdd-release-gate/);
});
