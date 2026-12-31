import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { trial } from '../../src/ops/wal-transfer-lab.js';
import { transfer, eligible } from '../../src/ops/wal-transfer.js';
test('size and memory limits retain online copy', () => {
  const limit = 192 * 1024 ** 2;
  assert.equal(eligible(limit, 2 ** 31), true);
  for (const size of [0, -1, NaN, limit + 1]) assert.equal(eligible(size, 2 ** 31), false);
  assert.equal(eligible(limit, 1024 ** 3), false);
});
test('same view under concurrent writes; both orders', async () => {
  const rows = await trial(true);
  assert.deepEqual(
    rows.map((r) => r.map((x) => x.mode)),
    [
      ['online', 'serialized'],
      ['serialized', 'online'],
    ],
  );
});
test('refuses unpinned source and never overwrites a serialized file', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'gv-wal-'));
  const db = new Database(join(dir, 'source'));
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  });
  const file = join(dir, 'existing');
  writeFileSync(file, 'old');
  db.pragma('journal_mode=WAL');
  db.exec('CREATE TABLE t(x)');
  await assert.rejects(transfer(db, file), /transaction/);
  db.exec('BEGIN');
  db.prepare('SELECT * FROM t').all();
  await assert.rejects(transfer(db, file, 2 ** 31), /already exists/);
  assert.equal(readFileSync(file, 'utf8'), 'old');
  const data = db.serialize();
  data.fill(0, data.length - Number(db.pragma('page_size', { simple: true })));
  t.mock.method(db, 'serialize', () => data);
  const second = join(dir, 'copy.db');
  assert.equal(await transfer(db, second, 2 ** 31), 'online');
  const copy = new Database(second, { readonly: true });
  try {
    assert.deepEqual(copy.prepare('SELECT * FROM t').all(), []);
  } finally {
    copy.close();
  }
});
