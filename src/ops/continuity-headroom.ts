/** A point-in-time capacity estimate. Never opens SQLite or reserves disk blocks. */
import { lstatSync, statfsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { resolveEngramDbPath } from '../knowledge/engram-paths.js';
import { continuityBase } from './continuity-backup.js';
import { requiredContinuitySpace } from './continuity-space.js';

export function headroom(
  databaseBytes: number,
  walBytes: number,
  destinationFree: number,
  tempFree: number,
) {
  const required = requiredContinuitySpace(databaseBytes + walBytes);
  if (
    ![databaseBytes, walBytes, destinationFree, tempFree, required].every(
      (n) => Number.isSafeInteger(n) && n >= 0,
    )
  )
    throw Error('Invalid capacity measurement');
  const margin = Math.min(destinationFree, tempFree) - required;
  return {
    databaseBytes,
    walBytes,
    destinationFree,
    tempFree,
    required,
    margin,
    status: margin < 0 ? 'LOW_SPACE' : 'ENOUGH_SPACE',
  };
}

/** Both jobs use the same temp directory. Budget the full working sets there,
 * and independently on each destination. The fixed reserve applies once per device. */
export function overlapBudget(
  first: ReturnType<typeof headroom>,
  second: ReturnType<typeof headroom>,
  sameDestinationDevice: boolean,
) {
  const joint = headroom(
    first.databaseBytes + second.databaseBytes,
    first.walBytes + second.walBytes,
    sameDestinationDevice
      ? Math.min(first.destinationFree, second.destinationFree)
      : Math.min(first.tempFree, second.tempFree),
    Math.min(first.tempFree, second.tempFree),
  );
  const margin = Math.min(joint.margin, first.margin, second.margin);
  return {
    sameDestinationDevice,
    sharedTempRequired: joint.required,
    margin,
    status: margin < 0 ? 'LOW_SPACE' : 'ENOUGH_SPACE',
  };
}

function free(dir: string) {
  if (!lstatSync(dir).isDirectory()) throw Error('Invalid capacity directory');
  const { bavail, bsize } = statfsSync(dir);
  return bavail * bsize;
}

export function inspectHeadroom(source: string, destination: string, temp: string) {
  const db = lstatSync(source);
  const wal = lstatSync(source + '-wal', { throwIfNoEntry: false });
  if (!db.isFile() || (wal && !wal.isFile())) throw Error('Invalid continuity source');
  return headroom(db.size, wal?.size ?? 0, free(destination), free(temp));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (!process.env.LOCALAPPDATA || process.argv.length !== 2)
      throw Error('Expected local Windows environment');
    const base = continuityBase(process.env.LOCALAPPDATA, 'inspect');
    const rows = (['engram', 'nexus'] as const).map((store) => {
      const source =
        store === 'engram' ? resolveEngramDbPath() : resolve('.runtime', 'gentle-vanguard.db');
      return { store, ...inspectHeadroom(source, join(base, store), tmpdir()) };
    });
    const overlap = overlapBudget(
      rows[0]!,
      rows[1]!,
      lstatSync(join(base, 'engram')).dev === lstatSync(join(base, 'nexus')).dev,
    );
    console.log(JSON.stringify({ measuredAt: new Date().toISOString(), rows, overlap }));
    if (rows.some((row) => row.margin < 0)) process.exitCode = 1;
  } catch {
    // Keep private filesystem paths out of the portable receipt.
    console.error(JSON.stringify({ status: 'INCONCLUSIVE' }));
    process.exitCode = 2;
  }
}
