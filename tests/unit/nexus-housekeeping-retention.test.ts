import { test } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { MigrationRunner as CoreMigration } from '../../src/database/nexus/repositories/MigrationRunner.js';
import { MigrationRunner as WebMigration } from '../../apps/web-dashboard/server/database/repositories/MigrationRunner.js';
import { HousekeepingRepo as Core } from '../../src/database/nexus/repositories/HousekeepingRepo.js';
import { HousekeepingRepo as Web } from '../../apps/web-dashboard/server/database/repositories/HousekeepingRepo.js';

for (const [name, Migration, Repo] of [
  ['core', CoreMigration, Core],
  ['dashboard', WebMigration, Web],
] as const) {
  for (const operation of ['housekeeping', 'pruneAll'] as const) {
    test(
      name + ' ' + operation + ' preserves retention without count-triggered compaction',
      (t) => {
        const statements: string[] = [];
        const db = new Database(':memory:', { verbose: (sql) => statements.push(String(sql)) });
        t.after(() => db.close());
        new Migration(db).runMigrations();
        const repo = new Repo(db);
        const add = db.prepare(
          "INSERT INTO metric_snapshots(timestamp) VALUES(datetime('2025-01-01', ? || ' seconds'))",
        );
        const ids = () => db.prepare('SELECT id FROM metric_snapshots ORDER BY id').pluck().all();
        const rows = db.prepare(
          'SELECT tenant_id,key,response FROM response_cache ORDER BY tenant_id',
        );
        db.exec(
          "INSERT INTO response_cache(tenant_id,key,response) VALUES ('a','shared','alpha'),('b','shared','beta')",
        );
        const original = rows.all();
        for (let i = 1; i <= 1001; i++) {
          add.run(i);
          if (![499, 500, 501, 999, 1000, 1001].includes(i)) continue;
          const expected = ids().slice(-1000);
          for (let repeat = 0; repeat < 2; repeat++) {
            statements.length = 0;
            repo[operation]();
            assert.equal(db.inTransaction, false);
            assert.deepEqual(ids(), expected);
            assert.deepEqual(rows.all(), original);
            assert.deepEqual(
              statements.filter((sql) => /^\s*VACUUM\b/i.test(sql)),
              [],
              String(i),
            );
          }
        }
        assert.equal(db.pragma('integrity_check', { simple: true }), 'ok');
        assert.deepEqual(db.pragma('foreign_key_check'), []);
      },
    );
  }
}
