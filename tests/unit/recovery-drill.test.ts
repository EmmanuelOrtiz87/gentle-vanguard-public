import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { createHash } from 'node:crypto';
import { rehearse, withVerifiedNexusCopy } from '../../src/database/nexus/historical-backup.js';
import { runNpxTsxSync } from '../../src/core/run-command.js';

test('Nexus custom backup stores a verifiable manifest and rehearses exactly that file', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'gv-test-backup-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, "copies d'essai");
  mkdirSync(join(root, '.runtime'));
  const live = join(root, '.runtime', 'gentle-vanguard.db');
  const db = new Database(live);
  db.exec(
    "create table events(created_at text); insert into events values ('2026-01-01 09:00:00')",
  );
  db.close();
  const cli = join(import.meta.dirname, '../../scripts/database/db-backup.ts');
  const run = runNpxTsxSync(cli, ['backup', '--dir', dir, '--rehearse'], { cwd: root });
  assert.equal(run.status, 0, run.stderr + run.stdout);
  const { rehearsed: id, sha256 } = JSON.parse(run.stdout.trim().split(/\r?\n/).at(-1)!);
  const path = join(dir, id);
  const manifest = JSON.parse(readFileSync(path + '.manifest.json', 'utf8'));
  const bytes = readFileSync(path);
  assert.equal(sha256, createHash('sha256').update(bytes).digest('hex'));
  assert.equal(manifest.sha256, sha256);
  const verify = () =>
    rehearse('nexus', id, root, undefined, { directory: dir, requireHash: true });
  assert.equal((await verify()).historicalHash, true);
  let calls = 0;
  const restore = () =>
    withVerifiedNexusCopy(id, root, dir, (copy) => {
      calls++;
      assert.notEqual(copy, path);
      assert.deepEqual(readFileSync(copy), bytes);
    });
  await restore();
  bytes[bytes.length - 1] ^= 1;
  writeFileSync(path, bytes);
  await assert.rejects(verify(), /Huella/);
  await assert.rejects(restore(), /Huella/);
  bytes[bytes.length - 1] ^= 1;
  writeFileSync(path, bytes);
  writeFileSync(path + '.manifest.json', JSON.stringify({ ...manifest, sha256: undefined }));
  await assert.rejects(verify(), /Huella/);
  await assert.rejects(restore(), /Huella/);
  assert.equal(calls, 1);
});

test('Nexus does not issue a rehearsal receipt if a SQLite copy lacks dated events', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'gv-test-backup-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, '.runtime'));
  const db = new Database(join(root, '.runtime', 'gentle-vanguard.db'));
  db.exec('create table events(created_at text)');
  db.close();
  const cli = join(import.meta.dirname, '../../scripts/database/db-backup.ts');
  const run = runNpxTsxSync(cli, ['backup', '--rehearse'], { cwd: root });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /Sin eventos/);
  assert.doesNotMatch(run.stdout, /rehearsed/);
});

for (const failure of ['sqlite', 'rehearsal']) {
  test(
    'failed ' + failure + ' leaves only the previous backup for list, retention and restore latest',
    (t) => {
      const root = mkdtempSync(join(tmpdir(), 'gv-test-inventory-'));
      t.after(() => rmSync(root, { recursive: true, force: true }));
      const dir = join(root, '.runtime', 'backups');
      mkdirSync(dir, { recursive: true });
      const live = join(root, '.runtime', 'gentle-vanguard.db');
      const previous = 'gentle-vanguard_2026-01-01_10-00-00.db';
      const path = join(dir, previous);
      const db = new Database(path);
      db.exec(
        "create table events(created_at text); insert into events values ('2026-01-01 09:00:00')",
      );
      db.close();
      const bytes = readFileSync(path);
      const sha256 = createHash('sha256').update(bytes).digest('hex');
      writeFileSync(
        path + '.manifest.json',
        JSON.stringify({
          backup_name: previous,
          source: live,
          size_bytes: bytes.length,
          created_at: '2026-01-01T10:00:00Z',
          sha256,
        }),
      );
      if (failure === 'sqlite') writeFileSync(live, 'not a database');
      else {
        const empty = new Database(live);
        empty.exec('create table events(created_at text)');
        empty.close();
      }
      const cli = join(import.meta.dirname, '../../scripts/database/db-backup.ts');
      const run = runNpxTsxSync(cli, ['backup', '--rehearse'], { cwd: root });
      assert.equal(run.status, 1);
      assert.deepEqual(readdirSync(dir).sort(), [previous, previous + '.manifest.json']);
      const list = runNpxTsxSync(cli, ['list'], { cwd: root });
      assert.match(list.stdout, /1 backup\(s\) available/);
      assert.ok(list.stdout.includes(previous));
      // Intercept both destructive primitives in the fixture process.
      const guard = `
      import fs from 'node:fs';
      import cp from 'node:child_process';
      import {syncBuiltinESMExports} from 'node:module';
      fs.unlinkSync = () => {throw Error('unexpected deletion')};
      cp.spawnSync = (cmd,args) => {
        if(cmd!=='sqlite3' || !args[1]?.startsWith('.restore')) throw Error('unexpected process');
        console.log('simulated restore');
        return {status:0,stdout:'',stderr:''};
      };
      syncBuiltinESMExports();
    `;
      const simulated = (...args: string[]) =>
        runNpxTsxSync(
          '--import',
          ['data:text/javascript,' + encodeURIComponent(guard), cli, ...args],
          { cwd: root },
        );
      const retention = simulated('prune', '--keep', '1', '--rehearsed', previous, sha256);
      assert.equal(retention.status, 0, retention.stderr);
      assert.match(retention.stdout, /keeping all/);
      const restore = simulated('restore', 'latest');
      assert.equal(restore.status, 0, restore.stderr + restore.stdout);
      assert.match(restore.stdout, /simulated restore/);
      assert.ok(restore.stdout.includes(previous));
      assert.deepEqual(readFileSync(path), bytes);
    },
  );
}

for (const store of ['nexus', 'engram'] as const)
  test(
    store + ' recovery reopens the validated copy, preserves originals and rejects drift',
    async (t) => {
      const root = mkdtempSync(join(tmpdir(), 'gv-test-recovery-'));
      t.after(() => rmSync(root, { recursive: true, force: true }));
      const nexus = store === 'nexus';
      const id = nexus ? 'gentle-vanguard_2026-01-01_10-00-00.db' : '20260101';
      const dir = nexus ? join(root, '.runtime', 'backups') : join(root, '.backups', 'engram', id);
      mkdirSync(dir, { recursive: true });
      const source = join(dir, nexus ? id : 'engram.db');
      const live = nexus ? join(root, '.runtime', 'gentle-vanguard.db') : join(root, 'engram.db');
      const table = nexus ? 'events' : 'observations';
      for (const path of [source, live]) {
        const db = new Database(path);
        db.exec(
          'create table ' +
            table +
            '(created_at text,deleted_at text); insert into ' +
            table +
            " values ('2026-01-01 09:00:00',null)",
        );
        if (path === live) db.exec('insert into ' + table + " values ('2026-01-01 10:00:00',null)");
        db.close();
      }
      const before = readFileSync(source),
        current = readFileSync(live);
      const stamp = '2026-01-01T10:00:00Z';
      const metadata = nexus ? source + '.manifest.json' : join(dir, 'manifest.json');
      const data = nexus
        ? { backup_name: id, created_at: stamp, source: live, size_bytes: before.length }
        : {
            date: id,
            createdAt: stamp,
            source: live,
            dbBytes: before.length,
            counts: { observations: 1 },
            dbSha256: createHash('sha256').update(before).digest('hex'),
          };
      writeFileSync(metadata, JSON.stringify(data));
      const result = await rehearse(store, id, root, live);
      assert.deepEqual(
        [result.deltaSeconds, result.netRows, result.historicalHash],
        [3600, 1, !nexus],
      );
      assert.deepEqual(readFileSync(source), before);
      assert.deepEqual(readFileSync(live), current);
      await assert.rejects(rehearse(store, '../' + id, root, live), /Identificador/);
      writeFileSync(metadata, JSON.stringify({ ...data, dbSha256: 'bad', size_bytes: 0 }));
      await assert.rejects(rehearse(store, id, root, live), /Huella|Manifiesto/);
      writeFileSync(source + '-wal', 'pending');
      await assert.rejects(rehearse(store, id, root, live), /autocontenido/);
    },
  );
