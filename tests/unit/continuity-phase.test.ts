import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { readJsonOrThrow } from '../../src/core/json-io.js';
import { digest } from '../../src/database/nexus/historical-backup.js';
import { continuity } from '../../src/ops/continuity-backup.js';
import { compareHash, comparePhases } from '../../src/ops/continuity-phase-lab.js';

test('digest preserves order and tails across alternating buffers and rejects missing input', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'gv-d5-digest-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  const file = join(dir, 'input');
  await assert.rejects(digest(file), { code: 'ENOENT' });
  const block = 1024 * 1024;
  const data = Buffer.alloc(block * 4 + 31);
  for (let i = 0; i < data.length; i++) data[i] = i % 251;
  for (const n of [0, 1, block - 1, block, block + 1, 2 * block, 3 * block + 11, data.length]) {
    const content = data.subarray(0, n);
    writeFileSync(file, content);
    assert.equal(await digest(file), createHash('sha256').update(content).digest('hex'));
  }
});
test('receipts persist prepublication timings and the result includes final rotation', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'gv-d5-timed-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  const file = join(dir, 'fixture.db');
  const db = new Database(file);
  try {
    db.pragma('journal_mode=WAL');
    db.exec("CREATE TABLE events(created_at TEXT);INSERT INTO events VALUES(datetime('now'))");
  } finally {
    db.close();
  }
  const r = await continuity('nexus', dir, file, 'run');
  assert.ok(r.phasesMs && r.id);
  const method = readJsonOrThrow<{ transferMethod: string }>(
    join(dir, 'nexus', r.id, 'receipt.json'),
  ).transferMethod;
  assert.ok(['online', 'serialized'].includes(method));
  const { publish, rotation, total, ...phases } = r.phasesMs;
  assert.deepEqual(Object.keys(phases), ['transfer', 'count', 'hash', 'rehearsal']);
  assert.ok(Object.values(r.phasesMs).every((v) => Number.isInteger(v) && v >= 0));
  assert.ok(
    Math.abs(total - publish - rotation - Object.values(phases).reduce((a, b) => a + b, 0)) <= 3,
  );
  assert.deepEqual(
    readJsonOrThrow<{ phasesMs: unknown }>(join(dir, 'nexus', r.id, 'receipt.json')).phasesMs,
    phases,
  );
  assert.equal((await continuity('nexus', dir, file, 'inspect')).assessment?.netRows, 0);
});
test('short paired labs validate identical snapshot bytes', async () => {
  assert.equal((await compareHash(true)).length, 2);
  for (const reverse of [false, true])
    assert.equal((await comparePhases(true, reverse)).times.length, 4);
});
