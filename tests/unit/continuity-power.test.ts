import assert from 'node:assert/strict';
import { test } from 'node:test';
import { powerEvidence } from '../../src/ops/continuity-power.js';

const base = Date.UTC(2026, 11, 30);
const first = { previous: base - 100, current: base, observed: base + 10 };
const second = { previous: base, current: base + 420000, observed: base + 423000 };
const points = [first, second];
const events = [
  '1 105 ' + (base + 11) + ' false',
  '2 506 ' + (base + 20),
  '3 507 ' + (base + 40000),
  '4 506 ' + (base + 40001),
  '5 507 ' + (base + 415000),
  '6 105 ' + (base + 416000) + ' true',
];
test('one late handover after two battery cycles retains both breaches', () => {
  const r = powerEvidence(points, events.join('\r\n'));
  assert.equal(r.status, 'OUTSIDE_TARGET');
  assert.deepEqual(
    r.cycles.map((c) => c.power),
    ['battery', 'battery'],
  );
  assert.deepEqual(r.resumptions, [
    { cycles: [1, 2], afterLastWakeMs: 5000, confirmedAfterLastWakeMs: 8000 },
  ]);
});
test('source changes, missing baselines and incomplete history cannot certify recovery', () => {
  const mixed = [events[0], events[1], '3 105 ' + (base + 30) + ' true', events[4]];
  assert.equal(powerEvidence(points, mixed.join('\n')).cycles[0].power, 'mixed');
  assert.equal(powerEvidence(points, events.slice(1).join('\n')).cycles[0].power, 'unknown');
  assert.equal(
    powerEvidence(points, [events[0].replace('false', 'true'), events[1], events[2]].join('\n'))
      .cycles[0].power,
    'ac',
  );
  const noProof = powerEvidence([first], events.join('\n'));
  assert.equal(noProof.status, 'INCONCLUSIVE');
  assert.deepEqual(noProof.resumptions, []);
  assert.throws(() => powerEvidence(points, events.slice().reverse().join('\n')));
  assert.throws(() => powerEvidence(points, '1 105 ' + base));
  assert.throws(() => powerEvidence(points, '1 506 ' + base + ' true'));
});
