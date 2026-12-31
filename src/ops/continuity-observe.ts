import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import { continuityBase, readReceipt } from './continuity-backup.js';
import { rotationInventory } from './continuity-inventory.js';
import { resolveEngramDbPath } from '../knowledge/engram-paths.js';
import { recoveryWindow } from '../database/nexus/recovery-objectives.js';

type Sample = { id: number; start: number; end: number };
export function handover(a: Sample, b: Sample, adjacent: boolean) {
  if (
    ![a.id, a.start, a.end, b.id, b.start, b.end].every((n) => Number.isSafeInteger(n) && n > 0) ||
    a.id > a.end ||
    a.start > a.end ||
    a.end > b.start ||
    b.start > b.end ||
    b.id > b.end ||
    a.id >= b.id
  )
    throw Error('Invalid chronology');
  const lowerMs = Math.max(a.start, b.id) - a.id,
    upperMs = b.end - a.id;
  const targetMs =
    recoveryWindow({ store: 'engram', date: new Date(a.id).toISOString() }, b.end).rpoSeconds *
    1000;
  return {
    previous: a.id,
    current: b.id,
    lowerMs,
    upperMs,
    targetMs,
    status: !adjacent
      ? 'INCONCLUSIVE'
      : upperMs <= targetMs
        ? 'WITHIN_SAMPLE'
        : lowerMs > targetMs
          ? 'OUTSIDE_TARGET'
          : 'INCONCLUSIVE',
  };
}
const timing = z.number().int().nonnegative();
const metrics = z.object({
  transferMethod: z.enum(['online', 'serialized']),
  phasesMs: z.object({ transfer: timing, count: timing, hash: timing, rehearsal: timing }),
});
async function run() {
  if (
    !process.env.LOCALAPPDATA ||
    process.argv.length !== 3 ||
    !/^([1-9]|1[0-2])$/.test(process.argv[2])
  )
    throw Error('Expected 1 to 12 handovers');
  const base = continuityBase(process.env.LOCALAPPDATA, 'inspect'),
    source = resolveEngramDbPath();
  let last: Sample | undefined,
    remaining = Number(process.argv[2]);
  const until = performance.now() + (remaining + 1) * 300000;
  while (performance.now() < until) {
    const start = Date.now();
    const inv = rotationInventory(base, 'engram', source, start);
    if (inv.status !== 'RECHECK') {
      if (!inv.latest || inv.issues.length) throw Error('Inventory unavailable');
      const now = { id: Number(inv.latest), start, end: Date.now() };
      if (last && start < last.end) throw Error('Clock moved backwards');
      if (last && last.id !== now.id) {
        const receipt = readReceipt(join(base, 'engram', inv.latest), inv.latest, source, 'engram');
        const parsed = metrics.safeParse(receipt);
        const ids = readdirSync(join(base, 'engram'))
          .filter((x) => /^\d{13}$/.test(x))
          .sort();
        console.log(
          JSON.stringify({
            ...handover(last, now, ids.at(-2) === String(last.id) && ids.at(-1) === inv.latest),
            metrics: parsed.success ? parsed.data : null,
          }),
        );
        if (--remaining === 0) return;
      }
      last = now;
    }
    await delay(2000);
  }
  throw Error('Incomplete observation');
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await run();
