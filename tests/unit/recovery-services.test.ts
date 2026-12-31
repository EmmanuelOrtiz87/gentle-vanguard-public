import { fileURLToPath } from 'node:url';
import { MigrationRunner } from '../../src/database/nexus/repositories/MigrationRunner.js';
import { EventRepo } from '../../src/database/nexus/repositories/EventRepo.js';
import { engramExecutable, labEnvironment } from '../../src/knowledge/engram-native-lab.js';
import { runNpxTsxSync, runSync } from '../../src/core/run-command.js';
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, existsSync, appendFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import Database from 'better-sqlite3';
import { continuity, continuityBase } from '../../src/ops/continuity-backup.js';
import { stagePoint } from '../../src/ops/recovery-services.js';
import { digest } from '../../src/database/nexus/historical-backup.js';

async function fixture(t: TestContext, store: 'engram' | 'nexus') {
  const base = mkdtempSync(join(tmpdir(), 'gv-service-test-'));
  t.after(() => rmSync(base, { recursive: true, force: true, maxRetries: 3 }));
  const source = join(base, 'source.db'),
    dir = join(base, 'restore');
  mkdirSync(dir);
  const db = new Database(source);
  db.exec(
    "CREATE TABLE events(created_at TEXT);INSERT INTO events VALUES(datetime('now'));CREATE TABLE observations(created_at TEXT,deleted_at TEXT);INSERT INTO observations VALUES(datetime('now'),null)",
  );
  db.close();
  const now = Date.now();
  await continuity(
    store,
    base,
    source,
    'run',
    () => now,
    () => 1e11,
  );
  rmSync(source);
  const point = join(base, store, String(now), 'copy.db');
  return {
    dir,
    source,
    point,
    restore: (ms = 0, path = source) => stagePoint(base, store, path, dir, now + ms),
  };
}
for (const store of ['engram', 'nexus'] as const) {
  test(
    store + ' restores without live DB, keeps original absent and refuses overwrite',
    async (t) => {
      const { restore, source, point } = await fixture(t, store);
      const hash = await digest(point);
      const result = await restore(3600001);
      assert.ok(result.ageSeconds > result.rpoSeconds);
      assert.equal(result.rtoSeconds, 14400);
      await assert.rejects(restore(), /EEXIST/);
      assert.equal(await digest(point), hash);
      assert.equal(existsSync(source), false);
    },
  );
}
test('clock drift, wrong source and altered point prevent service startup', async (t) => {
  const { restore, point } = await fixture(t, 'engram');
  await assert.rejects(restore(-1), /clock drift/);
  await assert.rejects(restore(0, 'another'), /Unverified receipt/);
  appendFileSync(point, 'damaged');
  await assert.rejects(restore(), /Damaged recovery point/);
});
test('unmanaged contents are preserved', async (t) => {
  const { restore, point } = await fixture(t, 'nexus');
  const manual = point + '.notes';
  writeFileSync(manual, 'manual');
  await assert.rejects(restore(), /Unexpected contents/);
  assert.ok(existsSync(manual));
});

test('cold start of both services after losing both original files', async (t) => {
  const exe = engramExecutable();
  if (!exe) return t.skip('Requires local Engram');
  const cwd = mkdtempSync(join(tmpdir(), 'gv-recovery-pair-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true, maxRetries: 3 }));
  const env = { ...labEnvironment(cwd), PATH: dirname(exe) };
  const dir = join(cwd, '.runtime');
  mkdirSync(dir);
  const memory = join(cwd, 'engram.db'),
    nexus = join(dir, 'gentle-vanguard.db');
  const title = 'Synthetic observation restored privately';
  const save = runSync(
    exe,
    ['save', title, 'isolated recovery sample', '--project', 'gentle-vanguard'],
    { cwd, env, timeout: 15000 },
  );
  assert.equal(save.status, 0);
  const db = new Database(nexus);
  try {
    new MigrationRunner(db).runMigrations();
    new EventRepo(db).insertEvent('synthetic', 'seed');
  } finally {
    db.close();
  }
  const base = continuityBase(cwd, 'run');
  for (const [store, source] of [
    ['engram', memory],
    ['nexus', nexus],
  ] as const) {
    await continuity(store, base, source, 'run', Date.now, () => 1e11);
    rmSync(source);
  }
  const script = fileURLToPath(new URL('../../src/ops/recovery-services.ts', import.meta.url));
  const out = runNpxTsxSync(script, [], { cwd, env, timeout: 60000 });
  assert.equal(out.status, 0, out.stderr);
  assert.ok(!out.stdout.includes(title) && !out.stderr.includes(title));
  const report = JSON.parse(out.stdout);
  assert.equal(report.within, true);
  assert.deepEqual(
    report.points.map((p: { store: string }) => p.store),
    ['engram', 'nexus'],
  );
  assert.ok(!existsSync(memory) && !existsSync(nexus));
});
