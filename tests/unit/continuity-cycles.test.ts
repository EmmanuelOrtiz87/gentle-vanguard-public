import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assessEvents } from '../../src/ops/continuity-cycles.js';

const t = Date.UTC(2026, 11, 30);
const point = (i: number) => ({
  previous: t + (i - 1) * 180000,
  current: t + i * 180000,
  observed: t + i * 180000 + 1000,
});
const points = [0, 1, 2].map(point);
const enter = '10 506 ' + (t + 2000);
const leave = '13 507 ' + (t + 9000);
const pair = enter + '\r\n' + leave;

test('two consecutive cycles keep separate bounds', () => {
  const r = assessEvents(
    points,
    pair + '\n21 506 ' + (t + 190000) + '\n22 507 ' + (t + 200000) + '\n',
  );
  assert.equal(r.status, 'WITHIN_SAMPLE');
  assert.equal(r.cycles.length, 2);
});
test('empty, orphaned, repeated or unordered events cannot certify continuity', () => {
  for (const input of [
    '',
    leave,
    enter,
    pair + '\n20 506 ' + (t + 210000),
    enter + '\n11 506 ' + (t + 3000) + '\n' + leave,
    enter + '\n9 507 ' + (t + 9000),
    enter + '\n14 507 ' + t,
  ]) {
    assert.equal(assessEvents(points, input).status, 'INCONCLUSIVE');
  }
  assert.throws(() => assessEvents(points, '10 508 ' + t));
});
test('a breach remains visible with a later unfinished sleep', () => {
  const r = assessEvents(
    [point(0), { ...point(2), previous: t }],
    pair + '\n14 506 ' + (t + 400000),
  );
  assert.equal(r.status, 'OUTSIDE_TARGET');
  assert.equal(r.unpaired, 1);
});
test('missing journal entries and older cycles remain inconclusive', () => {
  assert.equal(assessEvents([point(0), point(2)], pair).status, 'INCONCLUSIVE');
  assert.equal(assessEvents(points.slice(1), pair).status, 'INCONCLUSIVE');
});
