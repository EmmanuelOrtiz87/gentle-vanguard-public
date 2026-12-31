import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resume, standby } from '../../src/ops/continuity-resume.js';
const t = 1798574103742;
test('a prompt backup after sleep cannot erase stale exposure', () => {
  const r = resume(t, t + 50000, t + 301000, t + 302000, t + 305000);
  assert.equal(r.withinAtWake, false);
  assert.equal(r.handover, 'OUTSIDE_TARGET');
  assert.equal(r.toNextStartMs, 1000);
  assert.equal(r.toDetectionMs, 4000);
});
test('bracket wake events, including an uncertain detection near the deadline', () => {
  const a = [t, t + 1000, t + 120000, t + 180000] as const;
  assert.equal(resume(...a, t + 300000).handover, 'WITHIN_SAMPLE');
  assert.equal(resume(...a, t + 300001).handover, 'INCONCLUSIVE');
  assert.throws(() => resume(t, t + 5000, t + 4000, t + 10000, t + 11000));
  assert.throws(() => resume(t, t + 5000, t + 8000, t + 7000, t + 11000));
});

test('S0 uses the last confirmed snapshot at wake and preserves prior misses', () => {
  const r = standby(t, t + 10000, t + 301000, t + 305000, t + 320000, t + 420000, t + 425000);
  assert.equal(r.beforeWake, 'OUTSIDE_TARGET');
  assert.equal(r.afterWake, 'WITHIN_SAMPLE');
  assert.equal(r.previousAgeAtWakeMs, 19000);
  assert.equal(r.sleepMs, 310000);
  assert.throws(() => standby(t, t + 10, t + 20, t + 50, t + 40, t + 60, t + 70));
  assert.throws(() => standby(t, t + 30, t + 20, t + 35, t + 40, t + 60, t + 70));
});
