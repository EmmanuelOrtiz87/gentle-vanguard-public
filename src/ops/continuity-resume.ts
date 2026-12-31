/** Correlate a Windows sleep/wake pair with a single Engram handover. Epoch ms, no OS mutation. */
import { pathToFileURL } from 'node:url';
import { recoveryWindow } from '../database/nexus/recovery-objectives.js';

export function resume(
  previous: number,
  sleep: number,
  wake: number,
  current: number,
  observed: number,
) {
  const sequence = [previous, sleep, wake, current, observed];
  if (
    sequence.some(
      (n, i) =>
        !Number.isSafeInteger(n) || n < 1e12 || n >= 1e13 || (i > 0 && n <= sequence[i - 1]),
    )
  )
    throw Error('Expected an ordered pair of events bracketed by two recovery points');
  const limitMs =
    recoveryWindow({ store: 'engram', date: new Date(previous).toISOString() }, wake).rpoSeconds *
    1000;
  return {
    sleepMs: wake - sleep,
    previousAgeAtWakeMs: wake - previous,
    withinAtWake: wake - previous <= limitMs,
    limitMs,
    toNextStartMs: current - wake,
    toDetectionMs: observed - wake,
    handover:
      current - previous > limitMs
        ? 'OUTSIDE_TARGET'
        : observed - previous <= limitMs
          ? 'WITHIN_SAMPLE'
          : 'INCONCLUSIVE',
  };
}
/** S0 may publish while the screen is off. Require a confirmed observation before wake. */
export function standby(
  previous: number,
  sleep: number,
  during: number,
  seen: number,
  wake: number,
  current: number,
  observed: number,
) {
  if (
    ![previous, sleep].every((n) => Number.isSafeInteger(n) && n >= 1e12) ||
    previous >= sleep ||
    sleep >= during
  )
    throw Error('Invalid standby chronology');
  const after = resume(during, seen, wake, current, observed);
  return {
    sleepMs: wake - sleep,
    previousAgeAtWakeMs: after.previousAgeAtWakeMs,
    withinAtWake: after.withinAtWake,
    limitMs: after.limitMs,
    toNextStartMs: after.toNextStartMs,
    toDetectionMs: after.toDetectionMs,
    beforeWake:
      during - previous > after.limitMs
        ? 'OUTSIDE_TARGET'
        : seen - previous <= after.limitMs
          ? 'WITHIN_SAMPLE'
          : 'INCONCLUSIVE',
    afterWake: after.handover,
  };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  if (args.length === 8 && args[0] === '--s0' && args.slice(1).every((x) => /^\d{13}$/.test(x))) {
    const [previous, sleep, during, seen, wake, current, observed] = args.slice(1).map(Number);
    console.log(JSON.stringify(standby(previous, sleep, during, seen, wake, current, observed)));
  } else {
    if (args.length !== 5 || args.some((x) => !/^\d{13}$/.test(x)))
      throw Error('Expected previous sleep wake current observed in epoch ms');
    console.log(
      JSON.stringify(
        resume(Number(args[0]), Number(args[1]), Number(args[2]), Number(args[3]), Number(args[4])),
      ),
    );
  }
}
