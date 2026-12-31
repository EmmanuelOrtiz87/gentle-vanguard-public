import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { test, type TestContext } from 'node:test';
import { rollbackFlow } from '../../src/delivery/cli.ts';
import type { DeliveryCheckpoint } from '../../src/delivery/types.ts';

function fixture(t: TestContext) {
  const cp = {
    runId: 'fixture',
    state: 'pr_open',
    stateVersion: 1,
    branch: 'delivery/demo',
    prNumber: 42,
  } as DeliveryCheckpoint;
  const calls: string[][] = [];
  let transitions = 0;
  let resumes = 0;
  let fail = '';
  t.mock.method(childProcess, 'execSync', () => assert.fail('No shell commands'));
  t.mock.method(
    childProcess,
    'spawnSync',
    (exe: string, args: string[], opts: childProcess.SpawnOptions) => {
      assert.equal(opts.windowsHide, true);
      assert.ok(!opts.shell);
      calls.push([exe, ...args]);
      return { status: fail === args[0] ? 1 : 0 };
    },
  );
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
  const invoke = (scope: string, changes: Record<string, unknown> = {}, confirm = true) => {
    const checkpoint = { ...cp, ...changes } as DeliveryCheckpoint;
    return rollbackFlow(cp.runId, scope, confirm, {
      load: () => checkpoint,
      resume: () => {
        resumes++;
        return {
          checkpointData: fail === 'changed' ? { ...checkpoint, stateVersion: 2 } : checkpoint,
          canTransition: () => fail !== 'state',
          transition: () => {
            transitions++;
            return fail !== 'transition';
          },
        };
      },
    });
  };
  return {
    calls,
    invoke,
    stats: () => ({ transitions, resumes }),
    failOn: (step: string) => {
      fail = step;
    },
  };
}

test('invalid target or missing confirmation has no effects', (t) => {
  const f = fixture(t);
  for (const branch of [
    undefined,
    1,
    '',
    'main',
    'develop',
    'refs/heads/main',
    'bad name',
    '-x',
    '../demo',
    'bad&name',
  ]) {
    assert.notEqual(f.invoke('branch', { branch }).exitCode, 0);
  }
  for (const prNumber of [undefined, '42', 0, -1, 2.5, Number.MAX_SAFE_INTEGER + 1]) {
    assert.notEqual(f.invoke('pr', { prNumber }).exitCode, 0);
  }
  assert.notEqual(f.invoke('pr', { runId: 'other' }).exitCode, 0);
  assert.notEqual(f.invoke('pr', { state: 'rolled_back' }).exitCode, 0);
  assert.notEqual(f.invoke('pr', { stateVersion: undefined }).exitCode, 0);
  assert.notEqual(f.invoke('branch', {}, false).exitCode, 0);
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.stats(), { transitions: 0, resumes: 0 });
});

test('rollback passes argv separately and records success only once per operation', (t) => {
  const f = fixture(t);
  assert.equal(f.invoke('branch').state, 'rolled_back');
  assert.equal(f.invoke('pr').state, 'rolled_back');
  assert.deepEqual(f.calls, [
    ['gh', '--version'],
    ['git', 'push', 'origin', '--delete', 'refs/heads/delivery/demo'],
    ['gh', '--version'],
    ['gh', 'pr', 'close', '42'],
  ]);
  assert.equal(f.stats().transitions, 2);
});

test('a failed precondition or command never marks the rollback complete', (t) => {
  const f = fixture(t);
  for (const step of ['state', 'changed', '--version', 'push', 'pr', 'transition']) {
    f.failOn(step);
    const result = f.invoke(step === 'push' ? 'branch' : 'pr');
    assert.equal(result.state, 'pr_open');
    assert.notEqual(result.exitCode, 0);
    if (step === 'state' || step === 'changed') assert.deepEqual(f.calls, []);
    assert.equal(f.stats().transitions, step === 'transition' ? 1 : 0);
  }
});
