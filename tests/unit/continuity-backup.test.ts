import { readJsonOrThrow } from '../../src/core/json-io.js';
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdtempSync,
  rmSync,
  readdirSync,
  writeFileSync,
  symlinkSync,
  mkdirSync,
  existsSync,
} from 'node:fs';
import os, { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { continuity, expired, continuityBase } from '../../src/ops/continuity-backup.js';
import { readHistory } from '../../src/ops/continuity-history.js';

function setup(t: TestContext, store: 'engram' | 'nexus' = 'engram') {
  const base = mkdtempSync(join(tmpdir(), 'gv-d5-test-'));

  const source = join(base, 'live.db');
  const db = new Database(source);
  db.pragma('journal_mode=WAL');
  db.exec(
    "CREATE TABLE events(created_at TEXT);INSERT INTO events VALUES(datetime('now'));CREATE TABLE observations(created_at TEXT,deleted_at TEXT);INSERT INTO observations VALUES(datetime('now'),null)",
  );
  t.after(() => {
    db.close();
    rmSync(base, { recursive: true, force: true, maxRetries: 3 });
  });
  let time = Date.parse('2026-01-01T00:00:00Z');
  const run = () =>
    continuity(
      store,
      base,
      source,
      'run',
      () => ++time,
      () => 20e9,
    );
  const dir = join(base, store);
  return {
    base,
    source,
    db,
    dir,
    run,
    ids: () => readdirSync(dir).filter((x) => /^\d{13}$/.test(x)),
  };
}
test('automatic Engram evidence survives rotation and excludes failed backups and inspections', async (t) => {
  const { base, source, db, ids } = setup(t);
  let time = Date.UTC(2026, 11, 30);
  const automatic = () =>
    continuity(
      'engram',
      base,
      source,
      'run',
      () => ++time,
      () => 20e9,
      true,
    );
  await automatic();
  await automatic();
  await automatic();
  const rows = readHistory(base);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].current, rows[1].previous);
  assert.deepEqual(ids().sort(), [String(rows[1].previous), String(rows[1].current)]);
  await continuity(
    'engram',
    base,
    source,
    'inspect',
    () => ++time,
    () => 20e9,
    true,
  );
  db.exec('DROP TABLE observations');
  await assert.rejects(automatic());
  assert.deepEqual(readHistory(base), rows);
});
test('Nexus never writes the Engram history', async (t) => {
  const { base, source } = setup(t, 'nexus');
  for (let i = 0; i < 2; i++)
    await continuity(
      'nexus',
      base,
      source,
      'run',
      () => Date.UTC(2026, 11, 30) + i,
      () => 20e9,
      true,
    );
  assert.equal(existsSync(join(base, 'engram-handovers.tsv')), false);
});
test('daily recovery points, newest two and UTC boundaries', () => {
  const now = Date.UTC(2026, 11, 29, 12);
  const ids = Array.from({ length: 40 }, (_, i) => String(now - i * 86400000));
  ids.push(String(now - 3000), String(now - 6000));
  assert.equal(expired('engram', ids, now).length, 11);
  assert.equal(expired('nexus', ids, now).length, 27);
  assert.deepEqual(expired('nexus', ids.slice(-2), now), []);
  assert.deepEqual(expired('engram', [ids[38], ids[39]], now), []);
});
for (const store of ['nexus', 'engram'] as const)
  test(
    store + ' verifies a WAL snapshot before rotation and restores it in isolation',
    async (t) => {
      const { base, dir, source, run, ids, db } = setup(t, store);
      await run();
      await run();
      writeFileSync(join(dir, 'manual.db'), 'other');
      db.exec(
        "INSERT INTO events VALUES(datetime('now')); INSERT INTO observations VALUES(datetime('now'),null)",
      );
      assert.equal((await run()).removed, 1);
      assert.equal(ids().length, 2);
      assert.ok(existsSync(join(dir, 'manual.db')));
      const evidence = await continuity(store, base, source, 'inspect');
      assert.equal(evidence.points, 2);
      const report = readJsonOrThrow<{ checksMs: Record<string, number> }>(
        join(dir, ids().sort()[1], 'receipt.json'),
      );
      for (const key of [
        'copy',
        'hash',
        'integrityAndTables',
        'reads',
        'cleanupAndRehash',
        'liveRead',
      ])
        assert.ok(Number.isSafeInteger(report.checksMs[key]) && report.checksMs[key] >= 0);
      await assert.rejects(
        continuity(store, base, source, 'run', Date.now, () => 8 * 1024 ** 3),
        /space/,
      );
      db.exec('DROP TABLE ' + (store === 'nexus' ? 'events' : 'observations'));
      await assert.rejects(run());
      assert.equal(ids().length, 2);
    },
  );
test('tampering blocks retention and preserves the previous copy', async (t) => {
  const { run, dir, ids } = setup(t);
  await run();
  await run();
  writeFileSync(join(dir, ids()[0], 'copy.db'), 'corrupt');
  await assert.rejects(run(), /digest/);
  assert.equal(ids().length, 3);
});
test('foreign content blocks deletion', async (t) => {
  const { run, dir, ids } = setup(t);
  await run();
  await run();
  const other = join(dir, ids()[0], 'personal.txt');
  writeFileSync(other, 'keep');
  await assert.rejects(run(), /contents/);
  assert.ok(existsSync(other));
});
test('refuses linked storage and concurrent writers', async (t) => {
  const { base, source, dir, run } = setup(t);
  const foreign = join(base, 'other');
  mkdirSync(foreign);
  symlinkSync(foreign, join(base, 'nexus'), 'junction');
  await assert.rejects(continuity('nexus', base, source, 'run'), /Untrusted/);
  assert.deepEqual(readdirSync(foreign), []);
  await run();
  const lock = new Database(join(dir, '.rotation.sqlite'));
  try {
    lock.exec('BEGIN EXCLUSIVE');
    await assert.rejects(run(), /locked/);
  } finally {
    lock.close();
  }
});

import { launcher } from '../../src/ops/continuity-schedule.js';
test('hidden tasks wait for the correct store and propagate its exit status', () => {
  for (const store of ['engram', 'nexus'] as const) {
    const task = launcher(store, 'a root');
    assert.equal(task.interval, store === 'engram' ? 3 : 45);
    assert.ok(task.body.includes('WScript.Quit shell.Run('));
    assert.ok(task.body.endsWith(store + ' run", 0, True)\r\n'));
    assert.ok(task.body.includes(' --import tsx '));
  }
  assert.throws(() => launcher('engram', '%appdata%'));
});

test('fresh profiles provision only in run mode, never through junctions', (t) => {
  const { base } = setup(t);
  assert.throws(() => continuityBase(base, 'inspect'));
  const expected = join(base, 'GentleVanguard', 'continuity-v1');
  assert.equal(continuityBase(base, 'run'), expected);
  assert.equal(continuityBase(base, 'inspect'), expected);
  const other = join(base, 'alternate');
  mkdirSync(other);
  symlinkSync(expected, join(other, 'GentleVanguard'), 'junction');
  assert.throws(() => continuityBase(other, 'run'), /Untrusted/);
});

for (const serialized of [false, true]) {
  const label = serialized ? ' via serialize' : ' via backup';
  test(
    'WAL source holds a committed view only during transfer and releases it on return' + label,
    async (t) => {
      t.mock.method(os, 'freemem', () => (serialized ? 2 ** 31 : 0));
      const { db, run, dir } = setup(t);
      const original = Database.prototype.backup;
      let witnessed = false;
      const originalSerialize = Database.prototype.serialize;
      if (serialized)
        t.mock.method(Database.prototype, 'serialize', function (this: Database.Database) {
          assert.equal(this.inTransaction, true);
          db.exec("INSERT INTO observations VALUES(datetime('now'),null)");
          witnessed = true;
          return originalSerialize.call(this);
        });
      t.mock.method(
        Database.prototype,
        'backup',
        function (this: Database.Database, ...args: Parameters<typeof original>) {
          assert.equal(serialized, false);
          assert.equal(this.inTransaction, true);
          db.exec("INSERT INTO observations VALUES(datetime('now'),null)");
          witnessed = true;
          return original.apply(this, args);
        },
      );
      const point = await run();
      assert.ok(witnessed && point.id);
      const saved = new Database(join(dir, point.id, 'copy.db'), {
        readonly: true,
        fileMustExist: true,
      });
      try {
        assert.equal(saved.prepare('SELECT count(*) FROM observations').pluck().get(), 1);
        assert.equal(db.prepare('SELECT count(*) FROM observations').pluck().get(), 2);
        assert.equal(db.pragma('wal_checkpoint(TRUNCATE)', { simple: true }), 0);
      } finally {
        saved.close();
      }
      t.mock.restoreAll();
      t.mock.method(os, 'freemem', () => (serialized ? 2 ** 31 : 0));
      const next = await run();
      assert.ok(next.id);
      const again = new Database(join(dir, next.id, 'copy.db'), {
        readonly: true,
        fileMustExist: true,
      });
      try {
        assert.equal(again.prepare('SELECT count(*) FROM observations').pluck().get(), 2);
      } finally {
        again.close();
      }
    },
  );
  test(
    'rollback journal uses original unlocked backup and failed WAL releases the reader' + label,
    async (t) => {
      t.mock.method(os, 'freemem', () => (serialized ? 2 ** 31 : 0));
      const { db, run, ids } = setup(t);
      assert.equal(db.pragma('journal_mode=DELETE', { simple: true }), 'delete');
      const original = Database.prototype.backup;
      t.mock.method(
        Database.prototype,
        'backup',
        function (this: Database.Database, ...args: Parameters<typeof original>) {
          if (this.inTransaction) {
            assert.equal(serialized, false);
            db.exec("INSERT INTO observations VALUES(datetime('now'),null)");
            throw Error('synthetic interruption');
          }
          assert.equal(args.length, 1);
          return original.apply(this, args);
        },
      );
      await run();
      db.pragma('journal_mode=WAL');
      if (serialized)
        t.mock.method(Database.prototype, 'serialize', function (this: Database.Database) {
          assert.equal(this.inTransaction, true);
          db.exec("INSERT INTO observations VALUES(datetime('now'),null)");
          throw Error('synthetic interruption');
        });
      await assert.rejects(run(), /synthetic interruption/);
      assert.equal(db.pragma('wal_checkpoint(TRUNCATE)', { simple: true }), 0);
      assert.equal(ids().length, 1);
    },
  );
}
