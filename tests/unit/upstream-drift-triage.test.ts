/**
 * BL-2026-11-16 — decisión del reminder de triage de drifts upstream.
 * El gap: detección automática + absorción manual sin seguimiento.
 */
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { takeSessionReminders } from '../../src/session/session-reminders.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  decideReminder,
  pendingReview,
  reviewSource,
} from '../../src/ops/upstream-drift-triage.js';

test('partial review preserves older sources and reopens the same signature on a later change', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'GV upstream review '));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, '.runtime/upstream-watch');
  mkdirSync(dir, { recursive: true });
  mkdirSync(join(root, 'docs'));
  const write = (name: string, data: unknown) =>
    writeFileSync(join(dir, name + '.json'), JSON.stringify(data));
  const sig = '0123456789abcdef';
  const evidence = 'docs/review.md';
  writeFileSync(join(root, evidence), 'hooks@' + sig + ' rsc@' + sig);
  write('last-triage', { processedThrough: '2026-12-21' });
  const run = (checkedAt: string, failedFetches = 0) => {
    write('last-run', { checkedAt, drifts: 1, failedFetches });
    write('state', {
      checkedAt,
      sources: [
        { id: 'rsc', sig, changedAt: '2026-12-23' },
        { id: 'hooks', sig, changedAt: checkedAt },
      ],
    });
  };
  run('2026-12-24', 1);
  assert.throws(() => reviewSource(root, 'hooks', sig, evidence));
  run('2026-12-24');
  assert.throws(() => reviewSource(root, 'hooks', 'bad', evidence));
  assert.throws(() => reviewSource(root, 'hooks', sig, '../review.md'));
  reviewSource(root, 'hooks', sig, evidence);
  assert.match(pendingReview(root).reason, /rsc/);
  assert.doesNotMatch(pendingReview(root).reason, /hooks/);
  reviewSource(root, 'rsc', sig, evidence);
  assert.equal(pendingReview(root).remind, false);
  run('2026-12-25');
  assert.match(pendingReview(root).reason, /hooks/);
});

test('sin corrida del watcher: no recuerda', () => {
  assert.equal(decideReminder(null, null).remind, false);
  assert.equal(decideReminder({}, null).remind, false);
});

test('sin drifts: no recuerda', () => {
  assert.equal(
    decideReminder({ checkedAt: '2026-11-16T12:00:00Z', drifts: 0 }, null).remind,
    false,
  );
});

test('drifts sin triage previo: recuerda con conteo y fecha', () => {
  const d = decideReminder({ checkedAt: '2026-11-16T12:00:00Z', drifts: 7 }, null);
  assert.equal(d.remind, true);
  assert.ok(d.reason.includes('7 cambio(s)'));
});

test('triage posterior a la corrida: no recuerda de nuevo', () => {
  const d = decideReminder(
    { checkedAt: '2026-11-16T12:00:00Z', drifts: 7 },
    { processedThrough: '2026-11-16T12:00:00Z' },
  );
  assert.equal(d.remind, false);
});

test('triage anterior a la corrida: vuelve a recordar (nuevo drift)', () => {
  const d = decideReminder(
    { checkedAt: '2026-11-23T08:00:00Z', drifts: 2 },
    { processedThrough: '2026-11-16T12:00:00Z' },
  );
  assert.equal(d.remind, true);
});

test('una consulta sin red requiere reintento aunque no haya cambios visibles', () => {
  const result = decideReminder({ checkedAt: '2026-12-21', drifts: 0, failedFetches: 12 }, null);
  assert.ok(result.remind);
  assert.match(result.reason, /12 fuentes fallidas/);
});

test('una corrida limpia conserva el aviso anterior hasta su revisión', () => {
  const report = {
    checkedAt: '2026-12-21',
    drifts: 0,
    lastDrift: { checkedAt: '2026-12-20', drifts: 2 },
  };
  assert.ok(decideReminder(report, null).remind);
  assert.equal(decideReminder(report, { processedThrough: '2026-12-20' }).remind, false);
});

test('el inicio muestra la revisión pendiente una vez al día hasta que se confirma', () => {
  const root = mkdtempSync(join(tmpdir(), 'gv-review-reminder-'));
  const dir = join(root, '.runtime/upstream-watch');
  mkdirSync(dir, { recursive: true });
  mkdirSync(join(root, 'config'));
  writeFileSync(join(root, 'config/session-reminders.json'), '[]');
  writeFileSync(join(dir, 'last-run.json'), JSON.stringify({ checkedAt: '2026-12-18', drifts: 2 }));
  const day = new Date('2026-12-19T14:00:00Z');
  assert.match(takeSessionReminders(root, day)[0], /2 cambio/);
  assert.deepEqual(takeSessionReminders(root, day), []);
  assert.equal(takeSessionReminders(root, new Date('2026-12-20T14:00:00Z')).length, 1);
  writeFileSync(join(dir, 'last-triage.json'), JSON.stringify({ processedThrough: '2026-12-18' }));
  assert.deepEqual(takeSessionReminders(root, new Date('2026-12-21T14:00:00Z')), []);
});
