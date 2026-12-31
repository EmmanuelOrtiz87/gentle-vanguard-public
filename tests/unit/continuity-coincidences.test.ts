import test from 'node:test';
import assert from 'node:assert/strict';
import { assessMinute, correlate } from '../../src/ops/continuity-coincidences.js';
const now = 1798660504151;
const point = { previous: now - 180016, current: now, observed: now + 13273 };
const minute = new Date(now).toISOString().slice(0, 16) + ':00Z';
const receipt = (id: number, transfer = 11330) => ({
  id: String(id),
  phasesMs: { transfer, count: 4, hash: 60, rehearsal: 1451 },
  transferMethod: 'serialized',
  source: 'private',
  rows: 123,
});
test('matches by start, includes both orders and reports only timings and methods', () => {
  for (const offset of [-625, 0, 625]) {
    const [match] = correlate([receipt(now)], [receipt(now + offset)], [point]);
    assert.equal(match.startDeltaMs, offset);
    assert.equal(match.upperMs, 193289);
    assert.equal(match.lowerMs, 180016);
    assert.equal(match.limitMs, 300000);
    assert.doesNotMatch(JSON.stringify(match), /private|rows/);
  }
});
test('minute requires both starts and one attributable handover', () => {
  const pairs = correlate([receipt(now)], [receipt(now)], [point]);
  const report = assessMinute(pairs, minute);
  assert.equal(report.engramHandover, 'WITHIN_SAMPLE');
  assert.doesNotMatch(JSON.stringify(report), /private|rows/);
  assert.equal(assessMinute([...pairs, ...pairs], minute).pair, null);
  const boundary = Date.parse(minute) + 60000;
  const cross = correlate([receipt(boundary - 1)], [receipt(boundary)], []);
  assert.equal(cross.length, 1);
  assert.equal(assessMinute(cross, minute).matchingPairs, 0);
  assert.equal(assessMinute(pairs, '2026-12-30T22:10:00Z').engramHandover, 'INCONCLUSIVE');
  for (const bad of ['2026-02-30T22:10:00Z', '2026-12-30T22:10:01Z', minute.slice(0, -1)])
    assert.throws(() => assessMinute(pairs, bad), /UTC/);
});
test('minute keeps boundaries, uncertainty and missing history distinct', () => {
  const assess = (history: (typeof point)[]) =>
    assessMinute(correlate([receipt(now)], [receipt(now)], history), minute).engramHandover;
  assert.equal(assess([]), 'INCONCLUSIVE');
  assert.equal(assess([{ ...point, observed: point.previous + 300000 }]), 'WITHIN_SAMPLE');
  assert.equal(assess([{ ...point, previous: now - 300000 }]), 'INCONCLUSIVE');
  assert.equal(assess([{ ...point, previous: now - 300001 }]), 'OUTSIDE_TARGET');
});
test('does not claim overlap at rounded boundaries or for distant receipts', () => {
  for (const offset of [12845, 12843, 180000, -12845])
    assert.deepEqual(correlate([receipt(now)], [receipt(now + offset)], [point]), []);
});
test('flags missing or ambiguous confirmation, invalid phases never match', () => {
  for (const history of [[], [point, point], [{ ...point, current: now + 1 }]]) {
    const [match] = correlate([receipt(now)], [receipt(now + 625)], history);
    assert.equal(match.upperMs, null);
  }
  assert.throws(() => correlate([receipt(now, -1)], [receipt(now)], [point]));
  assert.throws(() => correlate([receipt(now)], [{ ...receipt(now), phasesMs: {} }], [point]));
});
