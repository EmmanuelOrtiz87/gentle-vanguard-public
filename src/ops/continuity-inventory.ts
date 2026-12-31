/** Advisory snapshot. No SQLite connection, mutation or change to the rotation policy. */
import { lstatSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { resolveEngramDbPath } from '../knowledge/engram-paths.js';
import { continuityBase, expired, readReceipt } from './continuity-backup.js';

export function rotationInventory(
  base: string,
  store: 'engram' | 'nexus',
  source: string,
  now = Date.now(),
) {
  if (!['engram', 'nexus'].includes(store)) throw Error('Invalid store');
  const root = join(base, store);
  if (!lstatSync(base).isDirectory() || !lstatSync(root).isDirectory())
    throw Error('Invalid directory');
  const list = () => readdirSync(root).sort();
  const before = list();
  const ids = before.filter((id) => /^\d{13}$/.test(id));
  const due = expired(store, ids, now);
  const pending = before.filter((name) => name.startsWith('.pending-')).length;
  const issues: { id: string; reason: string }[] = [];
  for (const id of ids) {
    const folder = join(root, id);
    if (Number(id) > now) issues.push({ id, reason: 'future' });
    try {
      readReceipt(folder, id, source, store);
    } catch {
      let reason = 'invalid-or-inaccessible';
      try {
        if (
          lstatSync(folder).isDirectory() &&
          readdirSync(folder).some((name) => name === 'copy.db-shm' || name === 'copy.db-wal')
        )
          reason = 'sqlite-sidecars';
      } catch {
        reason = 'inaccessible';
      }
      issues.push({ id, reason });
    }
  }
  const changing = pending > 0 || JSON.stringify(before) !== JSON.stringify(list());
  const status = changing
    ? 'RECHECK'
    : !ids.length
      ? 'EMPTY'
      : issues.length
        ? 'REVIEW'
        : due.length
          ? 'OVERDUE'
          : 'EXPECTED';
  return {
    store,
    status,
    points: ids.length,
    latest: ids.at(-1),
    due: due.length,
    pending,
    issues,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.length !== 2 || !process.env.LOCALAPPDATA)
    throw Error('Use without arguments on Windows');
  const base = continuityBase(process.env.LOCALAPPDATA, 'inspect');
  for (const store of ['engram', 'nexus'] as const) {
    const source =
      store === 'engram' ? resolveEngramDbPath() : resolve('.runtime', 'gentle-vanguard.db');
    console.log(JSON.stringify(rotationInventory(base, store, source)));
  }
}
