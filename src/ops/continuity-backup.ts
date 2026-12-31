import { transfer } from './wal-transfer.js';
import { recordHandover } from './continuity-history.js';
/** Separate rotation for D5. Never walk or prune legacy stores. */
import Database from 'better-sqlite3';
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  renameSync,
  rmdirSync,
  statfsSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import { digest, rehearseSnapshot } from '../database/nexus/historical-backup.js';
import { assessRecovery } from '../database/nexus/recovery-objectives.js';
import { readJsonOrThrow } from '../core/json-io.js';
import { resolveEngramDbPath } from '../knowledge/engram-paths.js';
import { requiredContinuitySpace } from './continuity-space.js';

type Store = 'engram' | 'nexus';
const schema = 'gv-continuity-v1';
const idPattern = /^\d{13}$/;
type Receipt = {
  schema: string;
  id: string;
  store: Store;
  sha256: string;
  source: string;
  rows: number;
  verified: boolean;
};
function directory(path: string) {
  const s = lstatSync(path);
  if (!s.isDirectory() || s.isSymbolicLink()) throw Error('Untrusted directory');
}
function regular(path: string) {
  const s = lstatSync(path);
  if (!s.isFile() || s.nlink !== 1) throw Error('Untrusted file');
  return s;
}
function free(path: string) {
  const fs = statfsSync(path);
  return fs.bavail * fs.bsize;
}
export function expired(store: Store, ids: string[], now: number) {
  const days = new Set<number>();
  const sorted = [...ids].sort().reverse();
  return sorted.filter((id, index) => {
    const day = Math.floor(Number(id) / 86400000);
    const daily =
      Math.floor(now / 86400000) - day < (store === 'engram' ? 30 : 14) && !days.has(day);
    days.add(day);
    return index >= 2 && !daily;
  });
}
export function readReceipt(folder: string, id: string, source: string, store: Store) {
  if (!idPattern.test(id)) throw Error('Invalid backup id');
  directory(folder);
  if (readdirSync(folder).sort().join('|') !== 'copy.db|receipt.json')
    throw Error('Unexpected contents');
  const file = join(folder, 'receipt.json');
  regular(file);
  regular(join(folder, 'copy.db'));
  const r = readJsonOrThrow<Receipt>(file);
  if (
    r.schema !== schema ||
    r.source !== source ||
    r.store !== store ||
    r.id !== id ||
    r.verified !== true ||
    !Number.isSafeInteger(r.rows) ||
    r.rows <= 0 ||
    !/^[a-f0-9]{64}$/.test(r.sha256)
  )
    throw Error('Unverified receipt');
  return r;
}
function verifyCopy(folder: string, r: Receipt) {
  return rehearseSnapshot({
    store: r.store,
    id: r.id,
    date: new Date(Number(r.id)).toISOString(),
    historicalHash: true,
    sha256: r.sha256,
    source: join(folder, 'copy.db'),
    live: r.source,
    expectedRows: r.rows,
  });
}

export async function continuity(
  store: Store,
  base: string,
  source: string,
  mode: 'run' | 'inspect',
  clock = Date.now,
  space = free,
  captureHistory = false,
) {
  if (!['engram', 'nexus'].includes(store) || !['run', 'inspect'].includes(mode))
    throw Error('Invalid invocation');
  const dir = join(base, store);
  directory(base);
  if (!lstatSync(dir, { throwIfNoEntry: false }) && mode === 'run') mkdirSync(dir, { mode: 0o700 });
  directory(dir);
  const file = join(dir, '.rotation.sqlite');
  if (lstatSync(file, { throwIfNoEntry: false })) regular(file);
  const lock = new Database(file, { timeout: 0 });
  try {
    lock.exec('BEGIN EXCLUSIVE');
    const now = clock();
    const ids = readdirSync(dir)
      .filter((n) => idPattern.test(n))
      .sort()
      .reverse();
    if (ids.some((i) => Number(i) > now)) throw Error('Clock moved backwards');
    if (mode === 'inspect') {
      if (!ids.length) throw Error('No recovery point');
      const folder = join(dir, ids[0]);
      const r = readReceipt(folder, ids[0], source, store);
      const result = await verifyCopy(folder, r);
      return { points: ids.length, assessment: assessRecovery(result), sha256: r.sha256 };
    }
    const size =
      regular(source).size + (lstatSync(source + '-wal', { throwIfNoEntry: false })?.size ?? 0);
    if (Math.min(space(dir), space(tmpdir())) < requiredContinuitySpace(size))
      throw Error('Insufficient free space');
    const id = String(now);
    if (!idPattern.test(id) || ids.includes(id)) throw Error('Invalid or repeated timestamp');
    const started = performance.now();
    let transferMethod = 'online';
    const phasesMs = { transfer: 0, count: 0, hash: 0, rehearsal: 0 };
    let phase = started;
    const lap = () => {
      const end = performance.now();
      const ms = Math.round(end - phase);
      phase = end;
      return ms;
    };
    const stage = mkdtempSync(join(dir, '.pending-'));
    const dbFile = join(stage, 'copy.db');
    const final = join(dir, id);
    try {
      const db = new Database(source, { readonly: true, fileMustExist: true, timeout: 3000 });
      try {
        // A WAL reader pins one committed view. Otherwise each incoming commit can
        // restart the online backup. Release before hashing and restore rehearsal.
        if (db.pragma('journal_mode', { simple: true }) === 'wal') {
          db.exec('BEGIN');
          db.prepare('SELECT count(*) FROM sqlite_schema').get();
          transferMethod = await transfer(db, dbFile);
        } else {
          await db.backup(dbFile);
        }
      } finally {
        db.close();
      }
      phasesMs.transfer = lap();
      const copy = new Database(dbFile, { readonly: true, fileMustExist: true });
      let rows: number;
      try {
        const table = store === 'nexus' ? 'events' : 'observations WHERE deleted_at IS NULL';
        rows = copy
          .prepare('SELECT count(*) FROM ' + table)
          .pluck()
          .get() as number;
      } finally {
        copy.close();
      }
      // SQLite can create empty read-only WAL sidecars in our private staging area.
      for (const suffix of ['-wal', '-shm']) {
        const side = dbFile + suffix;
        if (lstatSync(side, { throwIfNoEntry: false })) {
          if (suffix === '-wal' && regular(side).size) throw Error('Incomplete snapshot');
          unlinkSync(side);
        }
      }
      phasesMs.count = lap();
      const r = { store, id, schema, source, sha256: await digest(dbFile), verified: true, rows };
      phasesMs.hash = lap();
      const evidence = await verifyCopy(stage, r);
      if (evidence.restored.rows !== rows) throw Error('Row mismatch');
      phasesMs.rehearsal = lap();
      writeFileSync(
        join(stage, 'receipt.json'),
        JSON.stringify({
          ...r,
          phasesMs,
          checksMs: evidence.checksMs,
          transferMethod,
          assessment: assessRecovery(evidence),
        }),
        { flag: 'wx', mode: 0o600, flush: true },
      );
      readReceipt(stage, id, source, store);
      renameSync(stage, final);
    } finally {
      if (lstatSync(stage, { throwIfNoEntry: false })) {
        for (const f of [
          'copy.db',
          'copy.db-wal',
          'copy.db-shm',
          'copy.db-journal',
          'receipt.json',
        ]) {
          const path = join(stage, f);
          if (lstatSync(path, { throwIfNoEntry: false })) unlinkSync(path);
        }
        rmdirSync(stage);
      }
    }
    const publish = lap();
    const all = [id, ...ids];
    const remove = expired(store, all, now);
    // Fail before deleting anything if the second recovery point or a candidate changed.
    if (remove.length) {
      for (const i of [id, ids[0], ...remove]) {
        const folder = join(dir, i);
        const r = readReceipt(folder, i, source, store);
        if ((await digest(join(folder, 'copy.db'))) !== r.sha256)
          throw Error('Rotation halted: digest mismatch');
      }
      for (const i of remove) {
        const folder = join(dir, i);
        readReceipt(folder, i, source, store);
        unlinkSync(join(folder, 'copy.db'));
        unlinkSync(join(folder, 'receipt.json'));
        rmdirSync(folder);
      }
    }
    if (captureHistory && store === 'engram' && ids.length) {
      // Advisory only. A missing link prevents the history reader from certifying the cycle.
      try {
        recordHandover(base, { previous: Number(ids[0]), current: now, observed: clock() });
      } catch (error) {
        console.error('[D5] Backup complete, handover evidence unavailable', error);
      }
    }
    return {
      store,
      id,
      points: all.length - remove.length,
      removed: remove.length,
      phasesMs: {
        ...phasesMs,
        publish,
        rotation: lap(),
        total: Math.round(performance.now() - started),
      },
    };
  } finally {
    lock.close();
  }
}

export function continuityBase(local: string, mode: 'run' | 'inspect') {
  directory(local);
  let current = resolve(local);
  for (const part of ['GentleVanguard', 'continuity-v1']) {
    current = join(current, part);
    if (mode === 'run' && !lstatSync(current, { throwIfNoEntry: false })) {
      try {
        mkdirSync(current, { mode: 0o700 });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      }
    }
    directory(current);
  }
  return current;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [store, mode] = process.argv.slice(2);
  if (
    process.argv.length !== 4 ||
    (store !== 'engram' && store !== 'nexus') ||
    (mode !== 'run' && mode !== 'inspect') ||
    !process.env.LOCALAPPDATA
  )
    throw Error('Expected engram|nexus run|inspect on Windows');
  const base = continuityBase(process.env.LOCALAPPDATA, mode);
  const source =
    store === 'engram' ? resolveEngramDbPath() : resolve('.runtime', 'gentle-vanguard.db');
  console.log(JSON.stringify(await continuity(store, base, source, mode, Date.now, free, true)));
}
