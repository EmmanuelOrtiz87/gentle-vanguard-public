/** Disposable two-store endurance run. Never resolves active database paths. */
import Database from 'better-sqlite3';
import { once } from 'node:events';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { continuity } from './continuity-backup.js';

if (!isMainThread && workerData?.mode === 'soak28') {
  const writer = new Database(workerData.path, { fileMustExist: true });
  try {
    const stop = new Int32Array(workerData.control);
    do {
      writer.exec(
        "BEGIN; INSERT INTO events VALUES(datetime('now')); INSERT INTO observations VALUES(datetime('now'),NULL); COMMIT",
      );
      if (Atomics.add(stop, 1, 1) === 0) parentPort!.postMessage('ready');
      await sleep(10);
    } while (!Atomics.load(stop, 0));
  } finally {
    writer.close();
  }
}

export async function soak(short = false) {
  const dir = mkdtempSync(join(tmpdir(), 'gv-d5-soak-'));
  const path = join(dir, 'fixture.db');
  const control = new Int32Array(new SharedArrayBuffer(8));
  let writer: Worker | undefined;
  const stores = ['engram', 'nexus'] as const;
  const previous = { engram: 0, nexus: 0 };
  const samples: {
    store: string;
    ms: number;
    writes: number;
    rows: number;
    removed: number | undefined;
    walBytes: number;
    final: boolean;
  }[] = [];
  try {
    const db = new Database(path);
    try {
      db.pragma('journal_mode=WAL');
      db.exec(
        'CREATE TABLE events(created_at TEXT);CREATE TABLE observations(created_at TEXT,deleted_at TEXT);CREATE TABLE fixture(payload BLOB);INSERT INTO fixture VALUES(zeroblob(' +
          (short ? 1048576 : 33554432) +
          '))',
      );
    } finally {
      db.close();
    }
    writer = new Worker(new URL(import.meta.url), {
      workerData: { mode: 'soak28', path, control: control.buffer },
      execArgv: ['--import', 'tsx'],
    });
    const exit = once(writer, 'exit').catch(() => [1]);
    await once(writer, 'message');
    const start = performance.now();
    async function cycle(final: boolean) {
      for (const store of stores) {
        const before = Atomics.load(control, 1);
        const t = performance.now();
        const clock = short ? () => Date.UTC(2026, 0, 1, 12) + samples.length : Date.now;
        const result = await continuity(store, dir, path, 'run', clock);
        const ms = Math.round(performance.now() - t);
        const after = Atomics.load(control, 1);
        const { assessment } = await continuity(store, dir, path, 'inspect', clock);
        const rows = assessment?.restored.rows;
        if (
          !result.id ||
          assessment?.id !== result.id ||
          !rows ||
          rows < before ||
          rows < previous[store] ||
          rows > assessment.active.rows ||
          (previous[store] ? (result.points ?? 0) < 2 : result.points !== 1) ||
          (final && (rows !== after || rows !== assessment.active.rows))
        )
          throw Error('Invalid recovery or rotation');
        previous[store] = rows;
        samples.push({
          store,
          ms,
          writes: after - before,
          rows,
          removed: result.removed,
          walBytes: statSync(path + '-wal', { throwIfNoEntry: false })?.size ?? 0,
          final,
        });
      }
    }
    do {
      await cycle(false);
      if (short && samples.length >= 6) break;
      await sleep(short ? 30 : 10000);
    } while (performance.now() - start < 360000);
    Atomics.store(control, 0, 1);
    if ((await exit)[0] !== 0) throw Error('Writer failed');
    await cycle(true);
    if (
      !short &&
      stores.some((store) => samples.filter((s) => s.store === store && s.writes > 0).length < 3)
    )
      throw Error('Insufficient concurrent cycles');
    return {
      elapsedMs: Math.round(performance.now() - start),
      commits: Atomics.load(control, 1),
      samples,
    };
  } finally {
    if (writer) await writer.terminate();
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}
if (isMainThread && process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.length !== 2) throw Error('No arguments accepted');
  const report = await soak();
  console.log(JSON.stringify({ elapsedMs: report.elapsedMs, commits: report.commits }));
  for (const store of ['engram', 'nexus']) {
    const group = report.samples.filter((s) => s.store === store);
    const ms = group
      .filter((s) => !s.final)
      .map((s) => s.ms)
      .sort((a, b) => a - b);
    console.log(
      JSON.stringify({
        store,
        cycles: ms.length,
        overlap: group.filter((s) => s.writes > 0).length,
        p50: ms[Math.ceil(ms.length / 2) - 1],
        p95: ms[Math.ceil(ms.length * 0.95) - 1],
        max: ms.at(-1),
        walMax: Math.max(...group.map((s) => s.walBytes)),
        last: group.at(-1),
      }),
    );
  }
}
