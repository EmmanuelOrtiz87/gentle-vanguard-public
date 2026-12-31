/** Local Engram handovers. No database paths, payloads or identifiers other than epoch ms. */
import { closeSync, fstatSync, lstatSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { recoveryWindow } from '../database/nexus/recovery-objectives.js';

type Point = { previous: number; current: number; observed: number };
const epoch = (n: number) => Number.isSafeInteger(n) && n >= 1e12 && n < 1e13;

function validate({ previous, current, observed }: Point) {
  if (![previous, current, observed].every(epoch) || previous >= current || current > observed)
    throw Error('Invalid Engram handover');
}

function journal(base: string, append: boolean) {
  const dir = lstatSync(base);
  if (!dir.isDirectory() || dir.isSymbolicLink()) throw Error('Untrusted history directory');
  const path = join(base, 'engram-handovers.tsv');
  const before = lstatSync(path, { throwIfNoEntry: false });
  if (before && (!before.isFile() || before.nlink !== 1)) throw Error('Untrusted history file');
  const fd = openSync(path, append ? (before ? 'a' : 'ax') : 'r', 0o600);
  try {
    const stat = fstatSync(fd);
    if (
      !stat.isFile() ||
      stat.nlink !== 1 ||
      (before && (stat.ino !== before.ino || stat.dev !== before.dev))
    )
      throw Error('History file changed');
    return fd;
  } catch (error) {
    closeSync(fd);
    throw error;
  }
}

// Called inside the rotation lock, after the new copy and rotation have succeeded.
export function recordHandover(base: string, point: Point) {
  validate(point);
  const fd = journal(base, true);
  try {
    writeFileSync(fd, [point.previous, point.current, point.observed].join('\t') + '\n');
  } finally {
    closeSync(fd);
  }
}

export function readHistory(base: string): Point[] {
  const fd = journal(base, false);
  try {
    const text = readFileSync(fd, 'utf8');
    if (!text.endsWith('\n')) throw Error('Incomplete history');
    return text
      .slice(0, -1)
      .split('\n')
      .map((line) => {
        if (!/^\d{13}\t\d{13}\t\d{13}$/.test(line)) throw Error('Malformed history');
        const [previous, current, observed] = line.split('\t').map(Number);
        const point = { previous, current, observed };
        validate(point);
        return point;
      });
  } finally {
    closeSync(fd);
  }
}

/** Require a confirmed point before sleep and a new point starting after wake. */
export function assessCycle(points: Point[], sleep: number, wake: number) {
  if (!epoch(sleep) || !epoch(wake) || sleep >= wake) throw Error('Invalid sleep interval');
  const limitMs =
    recoveryWindow({ store: 'engram', date: new Date(sleep).toISOString() }, wake).rpoSeconds *
    1000;
  const incomplete = (reason: string) => ({ status: 'INCONCLUSIVE' as const, reason, limitMs });
  let start = -1;
  let end = -1;
  for (const [i, p] of points.entries()) {
    validate(p);
    if (i && points[i - 1].observed > p.current) return incomplete('clock-or-order');
    if (p.observed < sleep) start = i;
    if (end < 0 && p.current > wake) end = i;
  }
  if (start < 0 || end < 0) return incomplete('unbracketed');
  let lowerMs = 0,
    upperMs = 0;
  for (let i = start + 1; i <= end; i++) {
    const p = points[i];
    if (points[i - 1].current !== p.previous) return incomplete('missing-handover');
    lowerMs = Math.max(lowerMs, p.current - p.previous);
    upperMs = Math.max(upperMs, p.observed - p.previous);
  }
  return {
    status:
      lowerMs > limitMs ? 'OUTSIDE_TARGET' : upperMs <= limitMs ? 'WITHIN_SAMPLE' : 'INCONCLUSIVE',
    limitMs,
    lowerMs,
    upperMs,
    handovers: end - start,
    sleep,
    wake,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const local = process.env.LOCALAPPDATA;
  if (!local || args.length !== 2 || !args.every((x) => /^\d{13}$/.test(x)))
    throw Error('Expected sleep and wake in epoch ms');
  const base = join(local, 'GentleVanguard', 'continuity-v1');
  const report = assessCycle(readHistory(base), Number(args[0]), Number(args[1]));
  console.log(JSON.stringify(report));
  if (report.status !== 'WITHIN_SAMPLE')
    process.exitCode = report.status === 'OUTSIDE_TARGET' ? 1 : 2;
}
