import type Database from 'better-sqlite3';
import os from 'node:os';
import { lstatSync, writeFileSync } from 'node:fs';
export function eligible(bytes: number, free: number) {
  return (
    Number.isSafeInteger(bytes) &&
    bytes > 0 &&
    bytes <= 192 * 1024 ** 2 &&
    free >= 1024 ** 3 + 4 * bytes
  );
}
/** Only a pinned WAL snapshot. A failed write must never be retried over the same file. */
export async function transfer(db: Database.Database, file: string, free = os.freemem()) {
  if (!db.inTransaction || db.pragma('journal_mode', { simple: true }) !== 'wal')
    throw Error('Expected WAL read transaction');
  if (lstatSync(file, { throwIfNoEntry: false })) throw Error('Destination already exists');
  const page = Number(db.pragma('page_size', { simple: true }));
  const bytes = page * Number(db.pragma('page_count', { simple: true }));
  if (!eligible(bytes, free)) {
    await db.backup(file, { progress: () => 1024 });
    return 'online';
  }
  const data = db.serialize();
  if (data.length !== bytes) throw Error('Incomplete serialization');
  // SQLite's sqlite3_serialize may zero-fill unreadable pages. Even a legitimate
  // empty page must use the online API, which propagates read errors.
  const zeros = Buffer.alloc(page);
  for (let offset = 0; offset < bytes; offset += page) {
    if (data.subarray(offset, offset + page).equals(zeros)) {
      await db.backup(file, { progress: () => 1024 });
      return 'online';
    }
  }
  writeFileSync(file, data, { flag: 'wx', mode: 0o600, flush: true });
  return 'serialized';
}
