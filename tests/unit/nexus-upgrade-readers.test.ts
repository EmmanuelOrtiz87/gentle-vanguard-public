import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { MigrationRunner as Core } from '../../src/database/nexus/repositories/MigrationRunner.js';
import { MigrationRunner as Dashboard } from '../../apps/web-dashboard/server/database/repositories/MigrationRunner.js';

const history = (db: Database.Database) =>
  db.prepare('SELECT id FROM _migrations ORDER BY id').pluck().all();
const cache = (db: Database.Database) =>
  db.prepare('SELECT tenant_id,key,response FROM response_cache ORDER BY tenant_id').all();

for (const journal of ['wal', 'delete']) {
  test('Nexus and dashboard share tenant data across a pinned ' + journal + ' reader', (t) => {
    const root = mkdtempSync(join(tmpdir(), 'gv-readers-'));
    const path = join(root, 'fixture.db');
    const writer = new Database(path, { timeout: 100 });
    let snapshot: Database.Database | undefined;
    t.after(() => {
      snapshot?.close();
      writer.close();
      rmSync(root, { recursive: true, force: true });
    });
    assert.equal(writer.pragma('journal_mode=' + journal, { simple: true }), journal);
    new Dashboard(writer).runMigrations();
    writer.exec(
      "INSERT INTO response_cache(tenant_id,key,response) VALUES ('a','shared','alpha'),('b','shared','beta')",
    );
    const before = history(writer);
    const expected = cache(writer);
    assert.ok(before.includes('900_alert_acks'));
    assert.ok(!before.includes('023_alert_acks'));
    writer.exec("INSERT INTO alert_acks(name,tenant_id) VALUES ('cpu','a')");
    assert.equal(expected.length, 2);
    const reader = new Database(path, { readonly: true, fileMustExist: true });
    snapshot = reader;
    reader.exec('BEGIN');
    assert.deepEqual(history(reader), before);
    const upgrade = () => new Core(writer).runMigrations();
    if (journal === 'wal') {
      upgrade();
      assert.ok(history(writer).includes('023_alert_acks'));
    } else {
      assert.throws(upgrade, { code: 'SQLITE_BUSY' });
      assert.deepEqual(history(writer), before);
      assert.equal(writer.inTransaction, false);
      assert.equal(
        writer
          .prepare("SELECT name FROM sqlite_master WHERE name='skill_execution_outcomes'")
          .get(),
        undefined,
      );
    }
    assert.deepEqual(cache(reader), expected);
    assert.deepEqual(history(reader), before);
    reader.exec('COMMIT');
    if (journal === 'delete') upgrade();
    const upgraded = history(reader);
    assert.ok(upgraded.includes('023_alert_acks'));
    assert.deepEqual(
      upgraded.filter((id) => before.includes(id)),
      before,
    );
    for (const Consumer of [Dashboard, Core, Dashboard]) {
      new Consumer(writer).runMigrations();
      assert.deepEqual(history(reader), upgraded);
      assert.deepEqual(cache(reader), expected);
      assert.deepEqual(reader.prepare('SELECT name,tenant_id FROM alert_acks').all(), [
        { name: 'cpu', tenant_id: 'a' },
      ]);
      assert.equal(reader.pragma('integrity_check', { simple: true }), 'ok');
      assert.deepEqual(reader.pragma('foreign_key_check'), []);
    }
  });
}
