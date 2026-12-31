/** Assess a chronological export of Kernel-Power 506/507 events against local Engram history. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { assessCycle, readHistory } from './continuity-history.js';

export function assessEvents(points: ReturnType<typeof readHistory>, input: string) {
  const cycles: ReturnType<typeof assessCycle>[] = [];
  let lastId = 0,
    lastTime = 0,
    unpaired = 0;
  let sleep: number | undefined;
  const lines = input.trim() ? input.trim().split(/\r?\n/) : [];
  for (const line of lines) {
    const match = /^(\d+) (506|507) ([1-9]\d{12})$/.exec(line);
    if (!match || !Number.isSafeInteger(Number(match[1])))
      throw Error('Expected record ID, 506 or 507, epoch ms');
    const id = Number(match[1]),
      time = Number(match[3]);
    if (id <= lastId || time <= lastTime) {
      return {
        status: 'INCONCLUSIVE' as const,
        reason: 'clock-or-order',
        cycles: [],
        unpaired: null,
      };
    }
    lastTime = time;
    lastId = id;
    if (match[2] === '506') {
      if (sleep !== undefined) unpaired++;
      sleep = time;
    } else if (sleep === undefined) {
      unpaired++;
    } else {
      cycles.push(assessCycle(points, sleep, time));
      sleep = undefined;
    }
  }
  if (sleep !== undefined) unpaired++;
  const status = cycles.some((c) => c.status === 'OUTSIDE_TARGET')
    ? 'OUTSIDE_TARGET'
    : unpaired || !cycles.length || cycles.some((c) => c.status === 'INCONCLUSIVE')
      ? 'INCONCLUSIVE'
      : 'WITHIN_SAMPLE';
  return { status, cycles, unpaired };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const local = process.env.LOCALAPPDATA;
  if (!local || process.argv.length !== 2)
    throw Error('Expected Kernel-Power records on stdin and LOCALAPPDATA');
  const report = assessEvents(
    readHistory(join(local, 'GentleVanguard', 'continuity-v1')),
    readFileSync(0, 'utf8'),
  );
  console.log(JSON.stringify(report));
  process.exitCode =
    report.status === 'WITHIN_SAMPLE' ? 0 : report.status === 'OUTSIDE_TARGET' ? 1 : 2;
}
