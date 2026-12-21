/**
 * BL-2026-11-16 — decisión del reminder de triage de drifts upstream.
 * El gap: detección automática + absorción manual sin seguimiento.
 */
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { takeSessionReminders } from '../../src/session/session-reminders.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decideReminder } from '../../src/ops/upstream-drift-triage.js';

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
