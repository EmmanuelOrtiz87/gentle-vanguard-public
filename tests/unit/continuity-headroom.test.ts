import { test } from 'node:test';
import assert from 'node:assert/strict';
import { headroom, inspectHeadroom, overlapBudget } from '../../src/ops/continuity-headroom.js';
import { mkdtempSync, writeFileSync, readdirSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('two individually viable jobs can exceed one shared reserve by a byte', () => {
  const floor = 8 * 1024 ** 3;
  const a = headroom(10, 1, floor + 98, floor + 100);
  const b = headroom(20, 2, floor + 100, floor + 99);
  assert.ok(a.margin > 0 && b.margin > 0);
  assert.deepEqual(overlapBudget(a, b, true), {
    sameDestinationDevice: true,
    sharedTempRequired: floor + 99,
    margin: -1,
    status: 'LOW_SPACE',
  });
  assert.equal(overlapBudget(a, b, false).margin, 0);
  assert.equal(overlapBudget(a, b, false).status, 'ENOUGH_SPACE');
});

test('separate destinations still respect shared temp and each individual minimum', () => {
  const floor = 8 * 1024 ** 3;
  const a = headroom(1, 0, floor + 3, floor + 4);
  const b = headroom(1, 0, floor + 3, floor + 9);
  assert.equal(overlapBudget(a, b, false).margin, -2);
  assert.equal(overlapBudget(b, a, false).margin, -2);
  assert.equal(overlapBudget(b, headroom(1, 0, floor, floor + 9), false).margin, -3);
  const huge = headroom(2 ** 51, 0, floor, floor);
  assert.throws(() => overlapBudget(huge, huge, true), /Invalid capacity/);
});

test('inspection is metadata-only and refuses invalid sources and missing destinations', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gv-space-'));
  const source = join(dir, 'synthetic');
  writeFileSync(source, 'not a database');
  assert.equal(inspectHeadroom(source, dir, dir).walBytes, 0);
  assert.throws(() => inspectHeadroom(source, join(dir, 'missing'), dir));
  assert.deepEqual(readdirSync(dir), ['synthetic']);
  assert.throws(() => inspectHeadroom(dir, dir, dir));
  mkdirSync(source + '-wal');
  assert.throws(() => inspectHeadroom(source, dir, dir));
  const second = join(dir, 'second');
  writeFileSync(second, 'a');
  writeFileSync(second + '-wal', 'abc');
  const row = inspectHeadroom(second, dir, dir);
  assert.equal(row.walBytes, 3);
  assert.equal(row.required, 8 * 1024 ** 3 + 12);
  assert.ok(!JSON.stringify(row).includes(dir));
});

test('D5 uses the tighter volume, includes WAL and accepts exact capacity', () => {
  const minimum = 8 * 1024 ** 3 + 3 * (1024 + 500);
  assert.deepEqual(headroom(1024, 500, minimum, minimum + 100), {
    databaseBytes: 1024,
    walBytes: 500,
    destinationFree: minimum,
    tempFree: minimum + 100,
    required: minimum,
    margin: 0,
    status: 'ENOUGH_SPACE',
  });
  const constrained = headroom(1024, 500, minimum + 100, minimum - 1);
  assert.equal(constrained.status, 'LOW_SPACE');
  assert.equal(constrained.margin, -1);
  assert.equal(headroom(1024, 0, minimum - 1, minimum).margin, 1499);
});

test('invalid or overflowing measurements cannot produce a capacity verdict', () => {
  for (const value of [NaN, -1, 0.5, Infinity, Number.MAX_SAFE_INTEGER]) {
    assert.throws(() => headroom(100, value, 100, 100));
  }
  assert.throws(() => headroom(1, 0, NaN, 10));
  assert.throws(() => headroom(1, 0, 10, -1));
});
