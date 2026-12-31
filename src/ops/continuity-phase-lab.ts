/** Paired local trial, no live stores or rotation. */
import Database from 'better-sqlite3';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, statSync, createReadStream, writeFileSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { digest } from '../database/nexus/historical-backup.js';

async function baseline(file: string) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file, { highWaterMark: 1024 * 1024 }))
    hash.update(chunk);
  return hash.digest('hex');
}
export async function compareHash(short = false) {
  const dir = mkdtempSync(join(tmpdir(), 'gv-d5-hash-'));
  try {
    const path = join(dir, 'fixture');
    writeFileSync(path, Buffer.alloc(short ? 2097169 : 182185984, 55));
    const ref = await baseline(path);
    const times = [];
    for (let i = 0; i < (short ? 2 : 12); i++) {
      const pair: Record<string, number> = {};
      for (const name of i % 2 ? ['B', 'A'] : ['A', 'B']) {
        const start = performance.now();
        const got = await (name === 'A' ? baseline(path) : digest(path));
        if (got !== ref) throw Error('mismatch');
        pair[name] = Math.round(performance.now() - start);
      }
      times.push(pair);
    }
    return times;
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}
async function buffered(file: string) {
  const fh = await open(file, 'r');
  try {
    const buf = Buffer.allocUnsafe(1024 * 1024);
    const hash = createHash('sha256');
    for (;;) {
      const { bytesRead } = await fh.read(buf, 0, buf.length, null);
      if (!bytesRead) return hash.digest('hex');
      hash.update(buf.subarray(0, bytesRead));
    }
  } finally {
    await fh.close();
  }
}
export async function comparePhases(short = false, confirm = false) {
  const base = mkdtempSync(join(tmpdir(), 'gv-d5-pair-'));
  const source = join(base, 'source.db');
  try {
    const seed = new Database(source);
    try {
      seed.pragma('journal_mode=WAL');
      seed.exec(
        'CREATE TABLE data (id INTEGER PRIMARY KEY,b BLOB);INSERT INTO data VALUES(1,zeroblob(' +
          (short ? 5243019 : 182000003) +
          '))',
      );
    } finally {
      seed.close();
    }
    const db = new Database(source, { readonly: true, fileMustExist: true });
    const times = [];
    let expected = '';
    try {
      for (let i = 0; i < (short ? 2 : 6); i++) {
        for (const label of (i % 2 === 1) !== confirm ? ['B', 'A'] : ['A', 'B']) {
          const file = join(base, 'sample-' + i + label + '.db');
          const start = performance.now();
          db.exec('BEGIN');
          try {
            db.prepare('SELECT count(*) FROM sqlite_schema').get();
            await db.backup(file, { progress: () => (label === 'A' ? 1024 : 4096) });
          } finally {
            db.exec('ROLLBACK');
          }
          const transferMs = Math.round(performance.now() - start);
          const t = performance.now();
          const hash = await (label === 'A' || confirm ? baseline(file) : buffered(file));
          const hashMs = Math.round(performance.now() - t);
          if (expected && hash !== expected) throw Error('Unequal snapshots');
          expected = hash;
          const copy = new Database(file, { readonly: true, fileMustExist: true });
          try {
            if (copy.pragma('integrity_check', { simple: true }) !== 'ok')
              throw Error('Integrity failure');
          } finally {
            copy.close();
          }
          times.push({ pair: i + 1, label, transferMs, hashMs });
          rmSync(file);
        }
      }
      return { size: statSync(source).size, times };
    } finally {
      db.close();
    }
  } finally {
    rmSync(base, { recursive: true, force: true, maxRetries: 3 });
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.length !== 2) throw Error('No arguments expected');
  console.log(JSON.stringify(await compareHash()));
  for (const confirm of [false, true])
    console.log(JSON.stringify(await comparePhases(false, confirm)));
}
