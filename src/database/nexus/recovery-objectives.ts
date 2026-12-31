// Diagnostic only. See rules/NORMATIVAS-OPS-DEVOPS.md, Disaster Recovery.
import { pathToFileURL } from 'node:url';
import { rehearse } from './historical-backup.js';

type Evidence = Pick<
  Awaited<ReturnType<typeof rehearse>>,
  'id' | 'store' | 'date' | 'historicalHash' | 'firstReadMs' | 'deltaSeconds'
>;

export function recoveryWindow(e: Pick<Evidence, 'store' | 'date'>, now: number) {
  const rpoSeconds = e.store === 'engram' ? 300 : 3600;
  const ageSeconds = Math.ceil((now - Date.parse(e.date)) / 1000);
  return { ageSeconds, rpoSeconds, rtoSeconds: 4 * 3600 };
}
export function assessRecovery<T extends Evidence>(e: T, now = Date.now()) {
  const { ageSeconds, rpoSeconds, rtoSeconds } = recoveryWindow(e, now);
  const valid =
    e.historicalHash &&
    Date.parse(e.date) <= now &&
    [ageSeconds, e.firstReadMs, e.deltaSeconds].every((v) => Number.isSafeInteger(v) && v >= 0);
  // A stale copy may still contain the latest row. Report both measurements.
  const exposure = !valid
    ? 'INCONCLUSIVE'
    : ageSeconds > rpoSeconds
      ? 'OUTSIDE_TARGET'
      : 'WITHIN_SAMPLE';

  return {
    ...e,
    ageSeconds,
    rpoSeconds,
    exposure,
    eventGapOverBudget: valid ? e.deltaSeconds > rpoSeconds : null,
    rtoSeconds,
    mtoSeconds: 8 * 3600,
    serviceRecovery: valid && e.firstReadMs > rtoSeconds * 1000 ? 'OUTSIDE_TARGET' : 'UNMEASURED',
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [store, id] = process.argv.slice(2);
  if (process.argv.length !== 4 || (store !== 'nexus' && store !== 'engram'))
    throw Error('Expected nexus|engram BACKUP_ID');
  const { date, historicalHash, firstReadMs, deltaSeconds } = await rehearse(store, id);
  console.log(
    JSON.stringify(assessRecovery({ store, id, date, historicalHash, firstReadMs, deltaSeconds })),
  );
}
