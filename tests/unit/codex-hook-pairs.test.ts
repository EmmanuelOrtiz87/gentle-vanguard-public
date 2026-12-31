import test from 'node:test';
import assert from 'node:assert/strict';
import { readJsonOrThrow } from '../../src/core/json-io.js';
import { checkCommand, compareLaunches } from '../../src/tools/codex-hook-pairs.js';

const message = 'warning3M · 3.000.000';
test('recognizes the pinned Windows command and rejects substitutions', () => {
  checkCommand(readJsonOrThrow('.codex/hooks.json'));
  assert.throws(
    () =>
      checkCommand({
        hooks: {
          PostToolUse: [{ hooks: [{ type: 'command', command_windows: 'other', timeout: 5 }] }],
        },
      }),
    /Unexpected/,
  );
  assert.throws(() => checkCommand({}), /Unexpected/);
});

test('alternates five pairs and reports median of paired differences', () => {
  const observed: string[] = [];
  const windows = [300, 400, 550, 650, 800],
    direct = [500, 200, 400, 600, 300];
  const report = compareLaunches((mode) => {
    observed.push(mode);
    return { ms: (mode === 'windows' ? windows : direct).shift()!, message };
  });
  assert.equal(observed.map((x) => x[0]).join(''), 'wddwwddwwd');
  assert.deepEqual(report.deltaMs, { min: -200, median: 150, max: 500 });
  assert.equal(report.pairs.length, 5);
});

test('rejects missing, inconsistent or late notices and process failures', () => {
  for (const ms of [0, NaN, 5001])
    assert.throws(() => compareLaunches(() => ({ ms, message })), /duration/);
  for (const bad of ['', 'warning3M', message + ' extra'])
    assert.throws(
      () => compareLaunches((mode) => ({ ms: 1, message: mode === 'windows' ? message : bad })),
      /notice/,
    );
  assert.throws(
    () =>
      compareLaunches(() => {
        throw Error('process failed');
      }),
    /process failed/,
  );
});
