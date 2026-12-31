import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handover } from '../../src/ops/continuity-observe.js';

const id = 1798573203593;
const first = { id, start: id + 179000, end: id + 179001 };
const second = { id: id + 180000, start: id + 181999, end: id + 182000 };
test('bounds include publication time, not only the new snapshot timestamp', () => {
  assert.deepEqual(handover(first, second, true), {
    previous: id,
    current: second.id,
    lowerMs: 180000,
    upperMs: 182000,
    targetMs: 300000,
    status: 'WITHIN_SAMPLE',
  });
  assert.equal(handover(first, { ...second, end: id + 300000 }, true).status, 'WITHIN_SAMPLE');
  assert.equal(handover(first, { ...second, end: id + 300001 }, true).status, 'INCONCLUSIVE');
  assert.equal(handover(first, second, false).status, 'INCONCLUSIVE');
});
test('a known absence after the objective proves a late handover', () => {
  const late = { ...first, start: id + 300001, end: id + 300002 };
  assert.equal(
    handover(late, { ...second, start: id + 301000, end: id + 301001 }, true).status,
    'OUTSIDE_TARGET',
  );
});
test('reject reversed scans, repeated ids, future and invalid clocks', () => {
  for (const b of [
    { ...second, id },
    { ...second, start: first.start },
    { ...second, id: second.end + 1 },
    { ...second, end: NaN },
  ])
    assert.throws(() => handover(first, b, true));
});
