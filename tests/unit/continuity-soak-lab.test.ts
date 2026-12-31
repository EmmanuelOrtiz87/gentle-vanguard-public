import Database from 'better-sqlite3';
import { mkdtempSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { continuity } from '../../src/ops/continuity-backup.js';
import { stagePoint } from '../../src/ops/recovery-services.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { soak } from '../../src/ops/continuity-soak-lab.js';

test('bounded WAL soak rotates both stores and catches up after the writer stops', async () => {
  const result = await soak(true);
  assert.ok(result.commits > 1);
  for (const store of ['engram', 'nexus']) {
    const series = result.samples.filter((s) => s.store === store);
    assert.deepEqual(
      series.map((s) => s.removed),
      [0, 0, 1, 1],
    );
    assert.equal(series[3].final, true);
    assert.equal(series[3].rows, result.commits);
    assert.equal(series[3].writes, 0);
  }
});

test('a staged WAL lookup leaves the retained receipt usable for the next rotation', async (t) => {
  const base = mkdtempSync(join(tmpdir(), 'gv-staged-'));
  t.after(() => rmSync(base, { recursive: true, force: true, maxRetries: 3 }));
  const source = join(base, 'source.db');
  const db = new Database(source);
  try {
    db.pragma('journal_mode=WAL');
    db.exec(
      "CREATE TABLE observations(created_at TEXT,deleted_at TEXT); INSERT INTO observations VALUES(datetime('now'),NULL)",
    );
  } finally {
    db.close();
  }
  let now = Date.UTC(2026, 11, 29, 12);
  const run = () => continuity('engram', base, source, 'run', () => ++now);
  await run();
  const second = await run();
  const dir = join(base, 'temporary');
  mkdirSync(dir);
  await stagePoint(base, 'engram', source, dir, now);
  const probe = new Database(join(dir, 'engram.db'), { readonly: true, fileMustExist: true });
  try {
    assert.equal(probe.prepare('SELECT count(*) FROM observations').pluck().get(), 1);
  } finally {
    probe.close();
  }
  assert.deepEqual(readdirSync(join(base, 'engram', String(second.id))).sort(), [
    'copy.db',
    'receipt.json',
  ]);
  assert.equal((await run()).removed, 1);
});
