import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assessQoderRead } from '../../src/integrations/qoder-readonly-probe.js';

test('accepts only the unseen fixture nonce from a successful Qoder response', () => {
  const output = JSON.stringify({ subtype: 'success', is_error: false, result: 'nonce-123\n' });
  assert.equal(assessQoderRead(0, output, 'nonce-123').qualified, true);
  assert.equal(assessQoderRead(0, output, 'different-nonce').qualified, false);
});

test('never qualifies failed, timed out, malformed or error responses', () => {
  const output = JSON.stringify({ subtype: 'success', is_error: false, result: 'nonce' });
  assert.equal(assessQoderRead(1, output, 'nonce').qualified, false);
  assert.equal(assessQoderRead(0, output, 'nonce', 'ETIMEDOUT').qualified, false);
  assert.equal(assessQoderRead(0, output, 'nonce', 'ENOENT').qualified, false);
  for (const value of [
    'broken',
    'null',
    '{}',
    '{"subtype":"success","is_error":true,"result":"nonce"}',
  ])
    assert.equal(assessQoderRead(0, value, 'nonce').qualified, false);
});
