/** Lower bound only. The newest two points are retained by rotation. Older points can be daily samples. */
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import { recoveryWindow } from '../database/nexus/recovery-objectives.js';
import { resolveEngramDbPath } from '../knowledge/engram-paths.js';
import { continuityBase, readReceipt } from './continuity-backup.js';
import { rotationInventory } from './continuity-inventory.js';

const timing = z.number().int().nonnegative().max(86400000);
const phases = z.object({ transfer: timing, count: timing, hash: timing, rehearsal: timing });
export function gap(previous: number, current: number, now: number, metrics?: unknown) {
  if (
    ![previous, current, now].every((x) => Number.isSafeInteger(x) && x >= 1e12 && x < 1e13) ||
    previous >= current ||
    current > now
  )
    throw Error('Invalid chronology');
  const limitMs =
    recoveryWindow({ store: 'engram', date: new Date(current).toISOString() }, now).rpoSeconds *
    1000;
  const p = phases.safeParse(metrics);
  // Four phases rounded independently to whole milliseconds.
  const elapsed = p.success ? Math.max(0, Object.values(p.data).reduce((a, b) => a + b, 0) - 2) : 0;
  if (elapsed > now - current) throw Error('Inconsistent duration');
  const minimumMs = current - previous + elapsed;
  return {
    previous,
    current,
    startGapMs: current - previous,
    minimumMs,
    limitMs,
    latestAgeMs: now - current,
    handover: minimumMs > limitMs ? 'OUTSIDE_TARGET' : 'INCONCLUSIVE',
    stale: now - current > limitMs,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.length !== 2 || !process.env.LOCALAPPDATA)
    throw Error('Expected no parameters on Windows');
  const base = continuityBase(process.env.LOCALAPPDATA, 'inspect'),
    source = resolveEngramDbPath(),
    root = join(base, 'engram');
  const inv = rotationInventory(base, 'engram', source);
  if (inv.status !== 'EXPECTED' || inv.points < 2) throw Error('Need two stable points');
  const latest = () =>
    readdirSync(root)
      .filter((x) => /^\d{13}$/.test(x))
      .sort()
      .slice(-2);
  const ids = latest();
  if (ids[1] !== inv.latest) throw Error('Rotation changed');
  readReceipt(join(root, ids[0]), ids[0], source, 'engram');
  const receipt = readReceipt(join(root, ids[1]), ids[1], source, 'engram');
  if (ids.join() !== latest().join()) throw Error('Rotation changed');
  console.log(
    JSON.stringify(
      gap(
        Number(ids[0]),
        Number(ids[1]),
        Date.now(),
        'phasesMs' in receipt ? receipt.phasesMs : undefined,
      ),
    ),
  );
}
