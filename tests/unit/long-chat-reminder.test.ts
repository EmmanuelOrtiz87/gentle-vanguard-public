import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { longChatReminder } from '../../src/session/session-reminders.js';

test('one suggestion per chat, by elapsed time or processed input count', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'gv-continuity-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const a = { CODEX_THREAD_ID: 'example' };
  const b = { ANTIGRAVITY_SESSION_ID: 'example' };
  assert.equal(longChatReminder(root, false, b), undefined);
  for (let i = 1; i < 20; i++) assert.equal(longChatReminder(root, true, a), undefined);
  assert.match(longChatReminder(root, true, a) ?? '', /chat nuevo/);
  assert.equal(longChatReminder(root, true, a), undefined);
  const later = Date.now() + 91 * 60_000;
  assert.match(longChatReminder(root, false, b, later) ?? '', /Engram/);
  assert.equal(longChatReminder(root, true, b, later), undefined);
  assert.equal(longChatReminder(root, true, { ...a, ...b }, later), undefined);
  assert.equal(longChatReminder(root, true, {}, later), undefined);
});
