/** Read-only D5 evidence. Coincident jobs do not imply simultaneous SQLite transfers. */
import { readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import { resolveEngramDbPath } from '../knowledge/engram-paths.js';
import { recoveryWindow } from '../database/nexus/recovery-objectives.js';
import { continuityBase, readReceipt } from './continuity-backup.js';
import { readHistory } from './continuity-history.js';
import { rotationInventory } from './continuity-inventory.js';

const ms = z
  .number()
  .int()
  .nonnegative()
  .max(Number.MAX_SAFE_INTEGER / 4);
const sample = z.object({
  id: z.string().regex(/^[1-9]\d{12}$/),
  transferMethod: z.enum(['online', 'serialized']),
  phasesMs: z.object({ transfer: ms, count: ms, hash: ms, rehearsal: ms }),
});
export function correlate(
  engram: unknown[],
  nexus: unknown[],
  history: ReturnType<typeof readHistory>,
) {
  const points = sample.array().parse(engram);
  const backups = sample.array().parse(nexus);
  return points.flatMap((e) =>
    backups.flatMap((n) => {
      const start = Number(e.id);
      const startDeltaMs = Number(n.id) - start;
      // Four independently rounded phases. Exclude 2 ms of rounding uncertainty.
      const first = startDeltaMs >= 0 ? e : n;
      const duration = Object.values(first.phasesMs).reduce((a, b) => a + b, 0);
      if (Math.abs(startDeltaMs) >= duration - 2) return [];
      const matches = history.filter((h) => h.current === start);
      const point = matches.length === 1 ? matches[0] : undefined;
      const limitMs =
        recoveryWindow({ store: 'engram', date: new Date(start).toISOString() }, start).rpoSeconds *
        1000;
      return [
        {
          engram: e,
          nexus: n,
          startDeltaMs,
          limitMs,
          lowerMs: point ? start - point.previous : null,
          upperMs: point ? point.observed - point.previous : null,
        },
      ];
    }),
  );
}

/** Match both starts inside one UTC minute. Only Engram has a handover journal. */
export function assessMinute(pairs: ReturnType<typeof correlate>, minute: string) {
  const start = Date.parse(minute);
  if (
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00Z$/.test(minute) ||
    !Number.isFinite(start) ||
    new Date(start).toISOString() !== minute.slice(0, -1) + '.000Z'
  )
    throw Error('Expected a UTC minute, e.g. 2026-12-30T22:10:00Z');
  const inside = (id: string) => Number(id) >= start && Number(id) < start + 60000;
  const matches = pairs.filter((p) => inside(p.engram.id) && inside(p.nexus.id));
  const pair = matches.length === 1 ? matches[0] : undefined;
  const lower = pair?.lowerMs,
    upper = pair?.upperMs;
  const engramHandover =
    !pair || typeof lower !== 'number' || typeof upper !== 'number' || lower <= 0 || upper < lower
      ? 'INCONCLUSIVE'
      : upper <= pair.limitMs
        ? 'WITHIN_SAMPLE'
        : lower > pair.limitMs
          ? 'OUTSIDE_TARGET'
          : 'INCONCLUSIVE';
  return { minute, matchingPairs: matches.length, engramHandover, pair: pair ?? null };
}

function inspect(local: string) {
  const base = continuityBase(local, 'inspect');
  function inventory(store: 'engram' | 'nexus') {
    const source =
      store === 'engram' ? resolveEngramDbPath() : resolve('.runtime', 'gentle-vanguard.db');
    const state = rotationInventory(base, store, source);
    if (state.status !== 'EXPECTED') throw Error('Unstable or unavailable rotation: ' + store);
    const folder = join(base, store);
    const ids = readdirSync(folder)
      .filter((id) => /^\d{13}$/.test(id))
      .sort();
    if (ids.length !== state.points || ids.at(-1) !== state.latest) throw Error('Rotation changed');
    return ids.map((id) => readReceipt(join(folder, id), id, source, store));
  }
  const engram = inventory('engram'),
    nexus = inventory('nexus');
  const pairs = correlate(engram, nexus, readHistory(base));
  for (const [store, before] of [
    ['engram', engram],
    ['nexus', nexus],
  ] as const) {
    if (JSON.stringify(inventory(store)) !== JSON.stringify(before))
      throw Error('Rotation changed');
  }
  return { scope: 'retained-receipts', pairs };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  if (!process.env.LOCALAPPDATA || (args.length && (args.length !== 2 || args[0] !== '--minute')))
    throw Error('Expected local Windows environment and optional --minute UTC');
  const report = inspect(process.env.LOCALAPPDATA);
  if (!args.length) console.log(JSON.stringify(report));
  else {
    const result = assessMinute(report.pairs, args[1]!);
    console.log(JSON.stringify(result));
    if (result.engramHandover !== 'WITHIN_SAMPLE')
      process.exitCode = result.engramHandover === 'OUTSIDE_TARGET' ? 1 : 2;
  }
}
