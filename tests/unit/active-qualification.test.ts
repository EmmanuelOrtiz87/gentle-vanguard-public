import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  activeClients,
  activeId,
  labResult,
  verifySurfaces,
} from '../../src/integrations/active-qualification.js';
const receipt = {
  scope: 'opencode-cli-assisted',
  protocol: 'v1',
  model: 'qwen2.5-coder:7b',
  session: 'ses_test',
  id: 42,
  skill: true,
  mcp: true,
};
const child = { status: 0, error: null, signal: null, stdout: JSON.stringify(receipt), stderr: '' };
test('active checks are explicit, local and independent of paused tools', () => {
  assert.equal(activeId(['--observe']), undefined);
  assert.equal(activeId(['--observe', '--verify-active', '42']), 42);
  for (const args of [
    ['--verify-active', '42'],
    ['--observe', '--verify-active', '0'],
    ['--observe', '--verify-active', '42', '--probe-local'],
  ])
    assert.throws(() => activeId(args));
  assert.deepEqual([...activeClients], ['OpenCode', 'Codex', 'MiniMax Code', 'GitHub Copilot']);
});
test('no credit across surfaces, observations, failed processes or partial evidence', () => {
  assert.ok(labResult(child, 42, false).verified);
  assert.ok(!labResult(child, 42, true).verified);
  assert.ok(!labResult(child, 43, false).verified);
  for (const c of [
    { ...child, status: 1 },
    { ...child, stdout: 'bad' },
    ...['session', 'mcp', 'skill', 'model', 'protocol'].map((k) => ({
      ...child,
      stdout: JSON.stringify({ ...receipt, [k]: null }),
    })),
  ])
    assert.ok(!labResult(c, 42, false).verified);
});
test('verify two CLI processes separately and never promote to GUI', async () => {
  const result = await verifySurfaces(
    42,
    () => child,
    async () => {},
  );
  assert.equal(result.desktop, 'not-tested');
  assert.deepEqual(
    result.results.map((r) => r.verified),
    [true, false],
  );
  assert.equal(result.allLabChecksPassed, false);
  const blocked = await verifySurfaces(
    42,
    () => assert.fail(),
    async () => {
      throw Error('remote');
    },
  );
  assert.equal(blocked.allLabChecksPassed, false);
  for (const row of blocked.results) assert.equal(row.model, receipt.model);
});

test('classify failure without copying stderr or markers', () => {
  const result = labResult(
    { ...child, status: 1, stderr: 'Error: No validated pair translated PRIVATE' },
    42,
    false,
  );
  assert.deepEqual(result, {
    verified: false,
    surface: 'opencode-cli-assisted',
    reason: 'pair-not-translated',
    model: receipt.model,
  });
});
