import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolve } from 'node:path';
import { runSync, type RunSyncResult } from '../../src/core/run-command.js';
import { checkDoctor, runIntegrityCheck } from '../../src/ops/stack-verify.js';
import { missingSources, targetResults, loadConfig } from '../../src/review/coverage-runner.js';

const successful = JSON.stringify({
  status: 'pass',
  summary: { total: 1, passed: 1, warned: 0, failed: 0, unverified: 0 },
  results: [{ status: 'pass' }],
});
const fake = (changes: Partial<RunSyncResult>) => (): RunSyncResult => ({
  stdout: '',
  stderr: '',
  signal: null,
  error: null,
  status: 0,
  ...changes,
});

test('Q4: each coverage target must exist and be measured, including secondary sources', () => {
  const config = loadConfig();
  assert.deepEqual(missingSources(config.coverageTargets), []);
  const target = config.coverageTargets.find((t) => t.name === 'secret-scanner')!;
  assert.deepEqual(target.source, ['src/security/secret-scanner.ts']);
  assert.equal(target.threshold, 70);
  const pair = { ...target, source: [...target.source, 'src/nonexistent-q4.ts'] };
  assert.deepEqual(missingSources([pair]), ['src/nonexistent-q4.ts']);
  const measured = (statements: number) => ({
    [resolve(target.source[0])]: { lines: 100, functions: 100, branches: 100, statements },
  });
  const [exact, missing] = targetResults([pair], measured(70));
  assert.equal(exact.passed, true);
  assert.equal(missing.passed, false);
  assert.equal(missing.reason, 'missing-coverage');
  assert.equal(targetResults([target], measured(69.9))[0].passed, false);
});

test('Q4: silent exit 1, null status, timeout and signals cannot pass either check', () => {
  for (const step of ['typecheck', 'universal'] as const) {
    for (const [reason, changes] of [
      ['nonzero-exit', { status: 1 }],
      ['missing-status', { status: null }],
      ['signal', { status: null, signal: 'SIGTERM' }],
      [
        'timeout',
        {
          status: null,
          signal: 'SIGTERM',
          error: Object.assign(new Error('deadline'), { code: 'ETIMEDOUT' }),
        },
      ],
    ] as const) {
      const r = runIntegrityCheck(step, fake(changes));
      assert.equal(r.status, 'FAIL');
      assert.equal(r.reason, reason);
      assert.equal(r.exitStatus, changes.status);
      assert.equal(r.step, step);
      assert.ok(Number.isFinite(r.durationMs));
    }
  }
});
test('Q4: TypeScript uses the local compiler and counts both diagnostic streams', () => {
  const r = runIntegrityCheck('typecheck', (exe, args, opts) => {
    assert.equal(exe, process.execPath);
    assert.deepEqual(args, [resolve('node_modules/typescript/bin/tsc'), '--noEmit']);
    assert.equal(opts?.timeout, 30000);
    return fake({ stdout: 'error TS1234', stderr: 'error TS2345' })();
  });
  assert.equal(r.status, 'FAIL');
  assert.match(r.message, /2 TypeScript/);
  assert.equal(runIntegrityCheck('typecheck', fake({})).status, 'PASS');
});
test('Q4: the universal report must be complete, consistent and from a successful process', () => {
  for (const stdout of [
    '',
    successful.slice(0, -1),
    '{"status":"pass"}',
    successful.replace('"passed":1', '"passed":0'),
  ]) {
    assert.equal(runIntegrityCheck('universal', fake({ stdout })).status, 'FAIL');
  }
  assert.equal(
    runIntegrityCheck('universal', fake({ stdout: successful, status: 1 })).status,
    'FAIL',
  );
});
test('Q4: slow but valid JSON from a hidden process is accepted within deadline', () => {
  const r = runIntegrityCheck('universal', (exe, _args, opts) => {
    assert.equal(opts?.timeout, 30000);
    return runSync(
      exe,
      ['-e', 'setTimeout(()=>console.log(process.argv[1]),125)', successful],
      opts,
    );
  });
  assert.equal(r.status, 'PASS');
  assert.ok((r.durationMs ?? 0) >= 100);
  assert.equal(r.exitStatus, 0);
});

test('Q4: doctor uses the native summary and rejects truncated or failed reports', () => {
  const data = { status: 'ok', summary: { total: 10, ok: 10, warnings: 0, blocked: 0, errors: 0 } };
  const stdout = JSON.stringify(data);
  assert.equal(checkDoctor(true, fake({ stdout })).status, 'PASS');
  for (const run of [
    fake({ stdout, status: 1 }),
    fake({ stdout: stdout.slice(0, -1) }),
    fake({ stdout: '{}' }),
    fake({
      stdout: JSON.stringify({
        ...data,
        status: 'warning',
        summary: { ...data.summary, ok: 9, warnings: 1 },
      }),
    }),
  ])
    assert.equal(checkDoctor(false, run).status, 'WARN');
});
