import assert from 'node:assert/strict';
import { linkSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { assessCycle, readHistory, recordHandover } from '../../src/ops/continuity-history.js';

const t0 = Date.UTC(2026, 11, 30);
const point = (from: number, to: number, seen = to + 5000) => ({
  previous: t0 + from,
  current: t0 + to,
  observed: t0 + seen,
});
const first = point(-180000, 0);
const cycle = (...next: ReturnType<typeof point>[]) =>
  assessCycle([first, ...next], t0 + 10000, t0 + 90000);

test('bounded sleep handover includes the exact limit and rejects ambiguous timing', () => {
  assert.equal(cycle(point(0, 295000)).status, 'WITHIN_SAMPLE');
  assert.equal(cycle(point(0, 295001)).status, 'INCONCLUSIVE');
  assert.equal(cycle(point(0, 300001)).status, 'OUTSIDE_TARGET');
  assert.equal(cycle().status, 'INCONCLUSIVE');
  assert.equal(assessCycle([point(0, 180000)], t0 + 1000, t0 + 70000).status, 'INCONCLUSIVE');
});
test('all links across multiple S0 publications must be observed and consecutive', () => {
  const rows = [first, point(0, 180000), point(180000, 360000), point(360000, 540000)];
  const check = (p: typeof rows) => assessCycle(p, t0 + 10000, t0 + 420000);
  assert.equal(check(rows).status, 'WITHIN_SAMPLE');
  assert.equal(check([first, rows[2], rows[3]]).status, 'INCONCLUSIVE');
  assert.equal(check([first, point(0, 360000), rows[3]]).status, 'OUTSIDE_TARGET');
  assert.equal(check([...rows, rows[1]]).status, 'INCONCLUSIVE');
  assert.throws(() => cycle(point(0, 180000, 170000)), /Invalid/);
  assert.throws(() => assessCycle(rows, t0, t0), /Invalid/);
});
test('history persists only epoch triples and refuses partial or linked files', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'gv-history-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'engram-handovers.tsv');
  recordHandover(dir, { ...first });
  recordHandover(dir, point(0, 180000));
  assert.deepEqual(readHistory(dir), [first, point(0, 180000)]);
  assert.equal(readFileSync(file, 'utf8').length, 84);
  writeFileSync(file, '123');
  assert.throws(() => readHistory(dir), /Incomplete/);
  writeFileSync(file, 'bad\n');
  assert.throws(() => readHistory(dir), /Malformed/);
  linkSync(file, join(dir, 'other'));
  assert.throws(() => recordHandover(dir, first), /Untrusted/);
  assert.equal(readFileSync(file, 'utf8'), 'bad\n');
});
