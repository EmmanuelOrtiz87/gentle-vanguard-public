/** Paired transfers of the same pinned view, with a separate writer. */
import Database from 'better-sqlite3';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { tmpdir, freemem } from 'node:os';
import { mkdtempSync, rmSync } from 'node:fs';
import { once } from 'node:events';
import { pathToFileURL } from 'node:url';
import { Worker, isMainThread, workerData, parentPort } from 'node:worker_threads';
import { setTimeout as pause } from 'node:timers/promises';
import { transfer, eligible } from './wal-transfer.js';
if (!isMainThread && workerData?.mode === 'wal31') {
  const db = new Database(workerData.source, { fileMustExist: true });
  try {
    const counter = new Int32Array(workerData.buffer);
    const insert = db.prepare('INSERT INTO data VALUES (?)');
    while (!Atomics.load(counter, 1)) {
      insert.run(Atomics.load(counter, 0));
      if (Atomics.add(counter, 0, 1) === 0) parentPort!.postMessage('ready');
      await pause(8);
    }
  } finally {
    db.close();
  }
}
export async function trial(small = false) {
  const dir = mkdtempSync(join(tmpdir(), 'gv-transfer-'));
  const source = join(dir, 'input.db');
  const control = new Int32Array(new SharedArrayBuffer(8));
  let writer: Worker | undefined;
  try {
    const seed = new Database(source);
    const original = createHash('sha256');
    const size = small ? 2 ** 20 : 182000003;
    try {
      seed.pragma('journal_mode=WAL');
      seed.exec('CREATE TABLE data(n INTEGER);CREATE TABLE payload(b BLOB)');
      const add = seed.prepare('INSERT INTO payload VALUES (?)');
      seed.transaction(() => {
        for (let start = 0; start < size; start += 1048576) {
          const chunk = Buffer.alloc(
            Math.min(size - start, 1048576),
            1 + ((start / 1048576) % 250),
          );
          original.update(chunk);
          add.run(chunk);
        }
      })();
    } finally {
      seed.close();
    }
    writer = new Worker(new URL(import.meta.url), {
      workerData: { mode: 'wal31', source, buffer: control.buffer },
      execArgv: ['--import', 'tsx'],
    });
    const done = once(writer, 'exit').catch(() => [1]);
    await once(writer, 'message');
    const db = new Database(source, { readonly: true, fileMustExist: true });
    const rows = [];
    try {
      const expected = original.digest('hex');
      for (let i = 0; i < (small ? 2 : 12); i++) {
        if (!small) {
          let retries = 0;
          while (!eligible(size + 2 ** 20, freemem()) && retries++ < 12) await pause(1000);
        }
        const samples = [];
        db.exec('BEGIN');
        try {
          const snapshot = db.prepare('SELECT n FROM data ORDER BY rowid').pluck().all();
          for (const mode of i % 2 === 0 ? ['online', 'serialized'] : ['serialized', 'online']) {
            const name = join(dir, i + mode + '.db');
            const before = Atomics.load(control, 0);
            const t = performance.now();
            const kind = await transfer(
              db,
              name,
              mode === 'online' ? 0 : small ? 2 ** 31 : undefined,
            );
            const elapsed = Math.round(performance.now() - t);
            const writes = Atomics.load(control, 0) - before;
            if (kind !== mode) {
              console.warn('fallback');
            }
            samples.push({ mode: kind, elapsed, writes });
            const copy = new Database(name, { readonly: true, fileMustExist: true });
            try {
              if (
                copy.pragma('integrity_check', { simple: true }) !== 'ok' ||
                JSON.stringify(snapshot) !==
                  JSON.stringify(copy.prepare('SELECT n FROM data ORDER BY rowid').pluck().all())
              )
                throw Error('View mismatch');
              const actual = createHash('sha256');
              for (const block of copy
                .prepare('SELECT b FROM payload ORDER BY rowid')
                .pluck()
                .iterate())
                actual.update(block as Buffer);
              if (actual.digest('hex') !== expected) throw Error('Payload mismatch');
            } finally {
              copy.close();
            }
            rmSync(name);
          }
        } finally {
          db.exec('ROLLBACK');
        }
        rows.push(samples);
      }
    } finally {
      db.close();
    }
    Atomics.store(control, 1, 1);
    if ((await done)[0] !== 0) throw Error('Writer failed');
    return rows;
  } finally {
    if (writer) await writer.terminate();
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}
if (isMainThread && process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  console.log(JSON.stringify(await trial()));
