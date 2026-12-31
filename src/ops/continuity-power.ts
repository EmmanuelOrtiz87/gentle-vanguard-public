/** Correlate Kernel-Power source changes with Engram recovery without changing the D5 verdict. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { assessEvents } from './continuity-cycles.js';
import { readHistory } from './continuity-history.js';

type History = ReturnType<typeof readHistory>;
type Source = 'battery' | 'ac' | 'unknown' | 'mixed';

export function powerEvidence(points: History, text: string) {
  const transitions: string[] = [];
  const changes: { time: number; source: Source }[] = [];
  let lastId = 0,
    lastTime = 0;
  for (const line of text.trim() ? text.trim().split(/\r?\n/) : []) {
    const row = /^([1-9]\d*) (105|506|507) ([1-9]\d{12})(?: (true|false))?$/.exec(line);
    if (!row || (row[2] === '105') !== (row[4] !== undefined))
      throw Error('Expected record ID, event, epoch ms and AcOnline only for 105');
    const id = Number(row[1]),
      time = Number(row[3]);
    if (!Number.isSafeInteger(id) || id <= lastId || time <= lastTime)
      throw Error('Unordered Kernel-Power records');
    lastId = id;
    lastTime = time;
    if (row[2] === '105') changes.push({ time, source: row[4] === 'true' ? 'ac' : 'battery' });
    else transitions.push(line);
  }
  const verdict = assessEvents(points, transitions.join('\n'));
  // One successful handover may cover multiple successive standby intervals.
  const resumptions = new Map<
    number,
    { cycles: number[]; wake: number; started: number; confirmed: number }
  >();
  const cycles = verdict.cycles.map((cycle, index) => {
    if (!('sleep' in cycle)) return { ...cycle, power: 'unknown' };
    const { sleep, wake } = cycle;
    const first = changes.filter((e) => e.time < sleep).at(-1)?.source ?? 'unknown';
    const power: Source =
      first === 'unknown'
        ? 'unknown'
        : changes.some((e) => e.time > sleep && e.time < wake && e.source !== first)
          ? 'mixed'
          : first;
    const next = points.find((p) => p.current > wake);
    if (next) {
      const group = resumptions.get(next.current) ?? {
        cycles: [],
        wake,
        started: next.current,
        confirmed: next.observed,
      };
      group.cycles.push(index + 1);
      group.wake = wake;
      resumptions.set(next.current, group);
    }
    return { ...cycle, power };
  });
  return {
    ...verdict,
    cycles,
    resumptions: [...resumptions.values()].map(({ cycles, wake, started, confirmed }) => ({
      cycles,
      afterLastWakeMs: started - wake,
      confirmedAfterLastWakeMs: confirmed - wake,
    })),
  };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const local = process.env.LOCALAPPDATA;
  if (!local || process.argv.length !== 2) throw Error('Expected Windows event export on stdin');
  const report = powerEvidence(
    readHistory(join(local, 'GentleVanguard', 'continuity-v1')),
    readFileSync(0, 'utf8'),
  );
  console.log(JSON.stringify(report));
  process.exitCode =
    report.status === 'WITHIN_SAMPLE' ? 0 : report.status === 'OUTSIDE_TARGET' ? 1 : 2;
}
