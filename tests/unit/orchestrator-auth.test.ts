import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateAction } from '../../src/security/security-orchestrator.js';
test('restricted operations require an explicit positive authentication decision', () => {
  for (const op of ['enable', 'disable', 'audit', 'scan'] as const) {
    for (const flag of [false, undefined, 'true' as unknown as boolean]) {
      assert.equal(
        evaluateAction(op, undefined, 'prompt', 'arbitrary', flag).status,
        'AUTH_REQUIRED',
      );
    }
    assert.equal(evaluateAction(op, undefined, 'prompt', undefined, true).status, 'OK');
  }
  assert.equal(evaluateAction('status').status, 'OK');
});
