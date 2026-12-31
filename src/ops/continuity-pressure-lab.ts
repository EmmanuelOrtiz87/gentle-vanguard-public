import { strict as assert } from 'node:assert';
import os from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { readJsonOrThrow } from '../core/json-io.js';
import { continuity } from './continuity-backup.js';
import { mock } from 'node:test';
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync, statfsSync } from 'node:fs';

// Direct entry only. SQLite's hard heap limit is process-wide and cannot be raised.
async function run() {
  assert.deepEqual(process.execArgv, ['--max-old-space-size=96', '--import', 'tsx']);
  assert.equal(process.argv.length, 2);
  const MiB = 1024 ** 2;
  const space = statfsSync(os.tmpdir());
  assert.ok(space.bavail * space.bsize > 8 * 1024 * MiB && os.freemem() > 1024 * MiB);
  const dir = mkdtempSync(join(os.tmpdir(), 'gv-pressure36-'));
  try {
    const path = join(dir, 'synthetic.db');
    const writer = new Database(path);
    try {
      assert.equal(writer.pragma('hard_heap_limit=16777216', { simple: true }), 16 * MiB);
      writer.pragma('journal_mode=WAL');
      writer.exec(
        'CREATE TABLE events(created_at TEXT);CREATE TABLE observations(created_at TEXT,deleted_at TEXT);CREATE TABLE fixture(payload BLOB);WITH RECURSIVE seq(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM seq WHERE i<1024) INSERT INTO fixture SELECT randomblob(65536) FROM seq',
      );
      mock.method(os, 'freemem', () => 32 * MiB);
      const append = () =>
        writer.exec(
          "BEGIN; INSERT INTO events VALUES(datetime('now')); INSERT INTO observations VALUES(datetime('now'),NULL); COMMIT",
        );
      append();
      let commits = 1;
      for (let cycle = 0; cycle < 4; cycle++)
        for (const store of ['engram', 'nexus'] as const) {
          const before = commits;
          const timer = setInterval(() => {
            append();
            commits++;
          }, 10);
          const start = performance.now();
          const result = await continuity(store, dir, path, 'run').finally(() =>
            clearInterval(timer),
          );
          const elapsed = Math.ceil(performance.now() - start);
          assert.ok(result.id);
          const receipt = readJsonOrThrow<{ transferMethod: string; rows: number }>(
            join(dir, store, result.id, 'receipt.json'),
          );
          assert.equal(receipt.transferMethod, 'online');
          const check = await continuity(store, dir, path, 'inspect');
          assert.equal(check.assessment?.id, result.id);
          assert.equal(check.assessment?.restored.rows, receipt.rows);
          assert.ok(receipt.rows >= before && receipt.rows <= commits && commits > before);
          assert.ok(elapsed < 300000);
          console.log(
            JSON.stringify({
              store,
              cycle,
              elapsed,
              rows: receipt.rows,
              writes: commits - before,
              removed: result.removed,
              rss: process.memoryUsage().rss,
            }),
          );
        }
    } finally {
      mock.restoreAll();
      writer.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await run();
