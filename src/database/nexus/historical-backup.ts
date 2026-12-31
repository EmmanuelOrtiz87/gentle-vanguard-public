import { inspectDatabase } from './recovery-drill.js';
import Database from 'better-sqlite3';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  constants,
  lstatSync,
  mkdtempSync,
  rmdirSync,
  rmSync,
  existsSync,
} from 'node:fs';
import { open } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { resolveEngramDbPath } from '../../knowledge/engram-paths.js';
import { readJsonOrThrow } from '../../core/json-io.js';

// Read the next block while hashing the current one. Never reuse a buffer still in flight.
export async function digest(file: string) {
  const handle = await open(file, 'r');
  try {
    const buffers = [Buffer.allocUnsafe(1024 * 1024), Buffer.allocUnsafe(1024 * 1024)];
    const hash = createHash('sha256');
    let index = 0;
    let read = handle.read(buffers[index], 0, buffers[index].length, null);
    for (;;) {
      const { bytesRead } = await read;
      if (!bytesRead) return hash.digest('hex');
      const data = buffers[index].subarray(0, bytesRead);
      index = 1 - index;
      read = handle.read(buffers[index], 0, buffers[index].length, null);
      hash.update(data);
    }
  } finally {
    await handle.close();
  }
}
type Store = 'nexus' | 'engram';
function standalone(path: string) {
  if (
    !lstatSync(path).isFile() ||
    ['-wal', '-journal'].some((ext) => existsSync(path + ext) && lstatSync(path + ext).size > 0)
  )
    throw Error('Se requiere un respaldo SQLite autocontenido');
}
function snapshot(path: string, store: Store) {
  const db = new Database(path, { readonly: true, fileMustExist: true });
  try {
    const from = store === 'nexus' ? 'events' : 'observations WHERE deleted_at IS NULL';
    const row = db
      .prepare(
        'SELECT count(*) AS rows,max(unixepoch(created_at)) AS last, count(unixepoch(created_at)) AS dated FROM ' +
          from,
      )
      .get() as { rows: number; last: number; dated: number };
    if (!row.rows || row.dated !== row.rows) throw Error('Sin eventos fechados verificables');
    return { rows: row.rows, last: row.last };
  } finally {
    db.close();
  }
}
export const nexusBackupId = /^gentle-vanguard_\d{4}-\d\d-\d\d_\d\d-\d\d-\d\d\.db$/;
type NexusOptions = { directory?: string; requireHash?: boolean };

async function checkedBackup(
  store: Store,
  id: string,
  root: string,
  engram: string,
  options: NexusOptions,
) {
  const nexus = store === 'nexus';
  if (!(nexus ? nexusBackupId : /^\d{8}$/).test(id)) throw Error('Identificador inválido');
  const live = nexus ? resolve(root, '.runtime', 'gentle-vanguard.db') : resolve(engram);
  const source = nexus
    ? join(options.directory ?? join(root, '.runtime', 'backups'), id)
    : join(root, '.backups', 'engram', id, 'engram.db');
  const manifest = nexus
    ? source + '.manifest.json'
    : join(root, '.backups', 'engram', id, 'manifest.json');
  standalone(source);
  const m = readJsonOrThrow<{
    source: string;
    backup_name: string;
    size_bytes: number;
    sha256?: string;
    created_at: string;
    date: string;
    createdAt: string;
    dbBytes: number;
    dbSha256: string;
    counts: { observations: number };
  }>(manifest);
  const date = nexus ? m.created_at : m.createdAt;
  const size = lstatSync(source).size;
  if (
    resolve(m.source) !== live ||
    !Number.isFinite(Date.parse(date)) ||
    Date.parse(date) > Date.now() ||
    (nexus ? m.backup_name !== id || m.size_bytes !== size : m.date !== id || m.dbBytes !== size)
  )
    throw Error('Manifiesto incompatible');
  const sha256 = await digest(source);
  const expected = nexus ? m.sha256 : m.dbSha256;
  if ((!nexus || options.requireHash || expected !== undefined) && sha256 !== expected)
    throw Error('Huella histórica ausente o inválida');
  return { source, live, date, sha256, historicalHash: expected !== undefined, counts: m.counts };
}

export async function verifyNexus(id: string, root: string, directory: string) {
  return checkedBackup('nexus', id, root, '', { directory, requireHash: true });
}

async function isolated<T>(
  source: string,
  sha256: string,
  inspect: (target: string) => T,
  mark?: (phase: string) => void,
) {
  const dir = mkdtempSync(join(tmpdir(), 'gv-d5-'));
  const target = join(dir, 'restore.db');
  try {
    copyFileSync(source, target, constants.COPYFILE_EXCL);
    mark?.('copy');
    if ((await digest(target)) !== sha256) throw Error('Copia distinta');
    mark?.('hash');
    return inspect(target);
  } finally {
    for (const suffix of ['-wal', '-shm', '-journal', '']) rmSync(target + suffix, { force: true });
    rmdirSync(dir);
  }
}

/** Restore only the verified bytes, even when the active database is missing. */
export async function withVerifiedNexusCopy<T>(
  id: string,
  root: string,
  directory: string,
  restore: (target: string) => T,
) {
  const { source, sha256 } = await verifyNexus(id, root, directory);
  return isolated(source, sha256, (target) => {
    if (inspectDatabase(target).integrity !== 'ok') throw Error('Integridad SQLite inválida');
    return restore(target);
  });
}

export async function rehearse(
  store: Store,
  id: string,
  root = process.cwd(),
  engram = resolveEngramDbPath(),
  options: NexusOptions = {},
) {
  const start = performance.now();
  const { source, live, date, sha256, historicalHash, counts } = await checkedBackup(
    store,
    id,
    root,
    engram,
    options,
  );
  return rehearseSnapshot(
    {
      store,
      id,
      date,
      sha256,
      historicalHash,
      source,
      live,
      expectedRows: store === 'engram' ? counts.observations : undefined,
    },
    start,
  );
}

export async function rehearseSnapshot(
  input: {
    store: Store;
    id: string;
    date: string;
    sha256: string;
    historicalHash: boolean;
    source: string;
    live: string;
    expectedRows?: number;
  },
  start = performance.now(),
) {
  const { store, id, date, sha256, historicalHash, source, live, expectedRows } = input;
  standalone(source);
  const checksMs: Record<string, number> = {};
  let last = performance.now();
  function mark(phase: string) {
    const now = performance.now();
    checksMs[phase] = Math.round(now - last);
    last = now;
  }
  const { evidence, restored, firstReadMs, again } = await isolated(
    source,
    sha256,
    (target) => {
      const evidence = inspectDatabase(target, true);
      mark('integrityAndTables');
      if (evidence.integrity !== 'ok') throw Error('Integridad SQLite inválida');
      const restored = snapshot(target, store);
      if (store !== 'nexus' && restored.rows !== expectedRows) throw Error('Recuento incompatible');
      const firstReadMs = Math.ceil(performance.now() - start);
      const again = snapshot(target, store);
      mark('reads');
      return { evidence, restored, firstReadMs, again };
    },
    mark,
  );
  standalone(source);
  if (
    again.last !== restored.last ||
    again.rows !== restored.rows ||
    (await digest(source)) !== sha256
  )
    throw Error('Cambió el respaldo o su relectura');
  mark('cleanupAndRehash');
  const active = snapshot(live, store);
  mark('liveRead');
  if (active.last < restored.last) throw Error('El último evento activo es anterior al restaurado');
  return {
    store,
    id,
    date,
    sha256,
    historicalHash,
    evidence,
    firstReadMs,
    restored,
    active,
    checksMs,
    deltaSeconds: active.last - restored.last,
    netRows: active.rows - restored.rows,
  };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [store, id] = process.argv.slice(2);
  if (process.argv.length !== 4 || !['engram', 'nexus'].includes(store))
    throw Error('Usage: recovery:drill -- nexus|engram ID');
  rehearse(store as Store, id)
    .then((report) => console.log(JSON.stringify(report)))
    .catch((error) => {
      console.error(error.message);
      process.exitCode = 1;
    });
}
