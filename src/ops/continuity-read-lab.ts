/** Compare SQLite inspection of isolated copies under concurrent WAL writes. */
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync, copyFileSync, statfsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { Worker, isMainThread, workerData, parentPort } from 'node:worker_threads';
import { setTimeout as sleep } from 'node:timers/promises';
import { digest } from '../database/nexus/historical-backup.js';
import { pathToFileURL } from 'node:url';

if (!isMainThread && workerData?.mode === 'read35') {
  const db = new Database(workerData.path, { fileMustExist: true });
  const stop = new Int32Array(workerData.stop);
  try {
    do {
      db.exec('INSERT INTO updates VALUES(randomblob(1024))');
      if (Atomics.add(stop, 1, 1) === 0) parentPort!.postMessage('started');
      await sleep(10);
    } while (!Atomics.load(stop, 0));
  } finally {
    db.close();
  }
}
async function compare() {
  const fs = statfsSync(tmpdir());
  if (fs.bavail * fs.bsize < 9 * 1024 ** 3) throw Error('Disk reserve');
  const dir = mkdtempSync(join(tmpdir(), 'gv-read35-'));
  const path = join(dir, 'live.db'),
    source = join(dir, 'snapshot.db'),
    target = join(dir, 'copy.db');
  let writer: Worker | undefined;
  try {
    const db = new Database(path);
    try {
      db.pragma('journal_mode=WAL');
      db.exec(
        'CREATE TABLE updates(payload BLOB);CREATE TABLE docs(id INTEGER PRIMARY KEY,body BLOB);WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<40000) INSERT INTO docs SELECT i,randomblob(3000) FROM n;CREATE INDEX idx ON docs(substr(body,1,24))',
      );
      await db.backup(source);
    } finally {
      db.close();
    }
    const hash = await digest(source);
    const stop = new Int32Array(new SharedArrayBuffer(8));
    writer = new Worker(new URL(import.meta.url), {
      workerData: { mode: 'read35', stop: stop.buffer, path },
      execArgv: ['--import', 'tsx'],
    });
    const ended = once(writer, 'exit').catch(() => [-1]);
    await once(writer, 'message');
    for (let i = 0; i < 6; i++) {
      for (const mapped of [i % 2 === 1, i % 2 === 0]) {
        const start = performance.now(),
          before = Atomics.load(stop, 1);
        copyFileSync(source, target);
        const copied = performance.now();
        assert.equal(await digest(target), hash, 'Copy mismatch');
        const checked = performance.now();
        const copy = new Database(target, { readonly: true, fileMustExist: true });
        try {
          if (mapped) copy.pragma('mmap_size=201326592');
          if (
            copy.pragma('integrity_check', { simple: true }) !== 'ok' ||
            copy.prepare('SELECT count(*) FROM docs').pluck().get() !== 40000
          )
            throw Error('Invalid inspection');
        } finally {
          copy.close();
        }
        const read = performance.now();
        assert.equal(await digest(source), hash, 'Source changed');
        const writes = Atomics.load(stop, 1) - before;
        if (!writes) throw Error('No concurrent writes');
        console.log(
          JSON.stringify({
            i,
            mapped,
            writes,
            copy: Math.round(copied - start),
            hash: Math.round(checked - copied),
            read: Math.round(read - checked),
            total: Math.round(performance.now() - start),
          }),
        );
      }
    }
    Atomics.store(stop, 0, 1);
    if ((await ended)[0] !== 0) throw Error('Writer failed');
  } finally {
    if (writer) await writer.terminate();
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}
if (isMainThread && process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  await compare();
