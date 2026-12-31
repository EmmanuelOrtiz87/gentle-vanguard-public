import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gap } from '../../src/ops/continuity-gap.js';
test('a recent point cannot conceal an overdue handover', () => {
  const r = gap(1798575370260, 1798575723731, 1798575733000, {
    transfer: 6622,
    count: 4,
    hash: 55,
    rehearsal: 2140,
  });
  assert.equal(r.startGapMs, 353471);
  assert.equal(r.minimumMs, 362290);
  assert.equal(r.stale, false);
  assert.equal(r.handover, 'OUTSIDE_TARGET');
});
test('rounded lower bound cannot certify a pass and rejects impossible chronology', () => {
  const t = 1798575370260;
  const p = { transfer: 10000, count: 1, hash: 1, rehearsal: 110000 };
  assert.equal(gap(t, t + 180000, t + 300010, p).handover, 'INCONCLUSIVE');
  assert.equal(gap(t, t + 180001, t + 300010, p).handover, 'OUTSIDE_TARGET');
  assert.equal(gap(t, t + 180000, t + 490000).stale, true);
  assert.throws(() => gap(t, t + 1, t + 2, p));
  assert.throws(() => gap(t, t, t + 1));
});
