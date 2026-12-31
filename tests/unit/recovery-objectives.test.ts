import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assessRecovery } from '../../src/database/nexus/recovery-objectives.js';
const sample = {
  store: 'engram' as const,
  id: 'sample',
  date: new Date(0).toISOString(),
  historicalHash: true,
  firstReadMs: 900,
  deltaSeconds: 0,
};
test('a stale copy with identical last event still exceeds the session target', () => {
  assert.equal(assessRecovery(sample, 300000).exposure, 'WITHIN_SAMPLE');
  assert.equal(assessRecovery(sample, 300001).exposure, 'OUTSIDE_TARGET');
  const idle = assessRecovery({ ...sample, deltaSeconds: 301 }, 1000);
  assert.equal(idle.exposure, 'WITHIN_SAMPLE');
  assert.equal(idle.eventGapOverBudget, true);
  assert.equal(assessRecovery({ ...sample, store: 'nexus' }, 3600000).exposure, 'WITHIN_SAMPLE');
  assert.equal(assessRecovery({ ...sample, store: 'nexus' }, 3600001).exposure, 'OUTSIDE_TARGET');
});
test('insufficient evidence and service recovery remain distinct', () => {
  for (const change of [
    { date: 'invalid' },
    { date: new Date(5000).toISOString() },
    { historicalHash: false },
    { firstReadMs: -1 },
    { deltaSeconds: NaN },
  ]) {
    assert.equal(assessRecovery({ ...sample, ...change }, 1000).exposure, 'INCONCLUSIVE');
  }
  assert.equal(assessRecovery(sample, 1000).serviceRecovery, 'UNMEASURED');
  assert.equal(
    assessRecovery({ ...sample, firstReadMs: 14400001 }, 1000).serviceRecovery,
    'OUTSIDE_TARGET',
  );
});
