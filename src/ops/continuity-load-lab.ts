/** Bound the write burst and use only a disposable, synthetic WAL source. */
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import type { continuity } from './continuity-backup.js';

const commits = 60;
if (!isMainThread && workerData?.mode === 'd5-writer') {
  const db = new Database(workerData.source, { fileMustExist: true });
  try {
    const stmt = db.prepare("INSERT INTO observations(created_at) VALUES(datetime('now'))");
    parentPort!.postMessage('ready');
    await once(parentPort!, 'message');
    for (let i = 0; i < commits; i++) {
      await delay(5);
      stmt.run();
    }
  } finally {
    db.close();
  }
}

export async function sample(run: typeof continuity, loaded: boolean) {
  const base = mkdtempSync(join(tmpdir(), 'gv-load-d5-'));
  const source = join(base, 'fixture.db');
  const db = new Database(source);
  let writer: Worker | undefined;
  try {
    db.pragma('journal_mode=WAL');
    db.exec(
      "CREATE TABLE observations(created_at TEXT,deleted_at TEXT,payload BLOB);INSERT INTO observations VALUES(datetime('now'),NULL,zeroblob(50331648))",
    );
    db.pragma('wal_checkpoint(TRUNCATE)');
    const size = statSync(source).size;
    // Warm both points so every timed sample verifies and rotates a third.
    for (let i = 0; i < 2; i++) await run('engram', base, source, 'run');
    if (loaded) {
      writer = new Worker(new URL(import.meta.url), {
        execArgv: process.execArgv.filter((a) => !a.startsWith('--input-type')),
        workerData: { mode: 'd5-writer', source },
      });
      await once(writer, 'message');
    }
    const exit = writer ? once(writer, 'exit').catch(() => [1]) : undefined;
    const start = performance.now();
    writer?.postMessage('write');
    const result = await run('engram', base, source, 'run');
    const ms = Math.round(performance.now() - start);
    const concurrent = Number(db.prepare('SELECT count(*) FROM observations').pluck().get()) - 1;
    if (exit && (await exit)[0] !== 0) throw Error('Writer failed');
    const proof = await run('engram', base, source, 'inspect');
    const copied = proof.assessment?.restored.rows;
    const active = proof.assessment?.active.rows;
    if (
      !result.id ||
      result.removed !== 1 ||
      proof.points !== 2 ||
      proof.assessment?.id !== result.id ||
      !copied ||
      active !== (loaded ? commits + 1 : 1) ||
      copied > active ||
      (loaded && !concurrent)
    )
      throw Error('Unverified sample');
    return { size, loaded, ms, concurrent, copied, active };
  } finally {
    if (writer) await writer.terminate();
    db.close();
    rmSync(base, { recursive: true, force: true, maxRetries: 3 });
  }
}
if (isMainThread && process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { continuity } = await import('./continuity-backup.js');
  for (const loaded of [false, true]) console.log(JSON.stringify(await sample(continuity, loaded)));
}
