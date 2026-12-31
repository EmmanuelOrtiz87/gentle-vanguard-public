import { coverage } from '../../src/ops/checkpoint-coverage.js';
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCheckpoint } from '../../src/ops/checkpoint-manager.js';
import { rehearseEndpoints } from '../../src/ops/checkpoint-rehearsal.js';
import { points, simulateRetention } from '../../src/ops/checkpoint-rehearsal-inventory.js';

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'gv-test-ck-'));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
  const session = join(root, '.session');
  mkdirSync(session);
  const source = join(session, 'state');
  const ids = [1, 2, 3, 4, 5, 6].map((i) => 'ckpt-2026122900000000' + i + '-01234567');
  for (let i = 0; i < 4; i++) {
    writeFileSync(source, 'a'.repeat(i + 1));
    createCheckpoint(root, { checkpointId: ids[i], prune: false });
  }
  writeFileSync(source, 'live');
  return { root, session, source, ids };
}
test('verifies separate endpoints via native restore, leaving active state alone', (t) => {
  const { root, session, source, ids } = fixture(t);
  const before = readdirSync(session, { recursive: true });
  const reports = rehearseEndpoints(root);
  assert.deepEqual(
    reports.map((r) => [r.id, r.bytes, r.matched]),
    [
      [ids[3], 4, 1],
      [ids[0], 1, 1],
    ],
  );
  assert.deepEqual(before, readdirSync(session, { recursive: true }));
  assert.equal(readFileSync(source, 'utf8'), 'live');
});
test('a corrupt copy never reaches the active session', (t) => {
  const { root, session, source, ids } = fixture(t);
  writeFileSync(join(session, 'checkpoints', ids[3], 'state'), 'bad');
  assert.throws(() => rehearseEndpoints(root), /CORRUPTED/);
  assert.equal(readFileSync(source, 'utf8'), 'live');
});
test('simulation leaves missing and invalid manifests outside both retention choices', async (t) => {
  const { root, session, ids } = fixture(t);
  for (const id of ids.slice(4)) {
    mkdirSync(join(session, 'checkpoints', id));
    writeFileSync(join(session, 'checkpoints', id, 'extra'), 'x');
  }
  writeFileSync(join(session, 'manifests', ids[5] + '.json'), '{}');
  const result = await simulateRetention(root);
  assert.equal(result.missing, 1);
  assert.equal(result.invalid, 1);
  assert.equal(result.excluded.logicalBytes, 2);
  assert.equal(result.keptBoth.logicalBytes, 7);
  assert.equal(result.onlyCurrent.logicalBytes, 2);
  assert.equal(result.bothCandidates.logicalBytes, 1);
  assert.equal(points(root).eligible.length, 4);
});
test('reserved destination, quarantine and links never become recovery inputs', async (t) => {
  const { root, session, ids } = fixture(t);
  const manifest = join(session, 'manifests', ids[3] + '.json');
  const original = readFileSync(manifest, 'utf8');
  for (const path of [
    'artex-report/x',
    'manifests/x',
    'checkpoints/x',
    'other:stream',
    'state.123.restore.tmp',
  ]) {
    writeFileSync(manifest, original.replace('"state"', JSON.stringify(path)));
    assert.throws(() => rehearseEndpoints(root), /Unexpected path/);
  }
  const dir = join(session, 'checkpoints', ids[3]);
  mkdirSync(join(dir, 'artex-report'));
  symlinkSync(join(session, 'manifests'), join(dir, 'linked'), 'junction');
  const result = await simulateRetention(root);
  assert.equal(result.skipped.quarantine, 1);
  assert.equal(result.skipped.links, 1);
});

test('an internally consistent manifest cannot hide a stored file', (t) => {
  const { root, session, ids } = fixture(t);
  writeFileSync(join(session, 'checkpoints', ids[3], 'extra'), 'unlisted');
  assert.throws(() => rehearseEndpoints(root), /Undeclared checkpoint entry/);
});

test('counts versions by path and digest once, newest missing manifest first', (t) => {
  const { root, session, ids } = fixture(t);
  for (const id of ids.slice(4)) {
    const dir = join(session, 'checkpoints', id);
    mkdirSync(dir);
    writeFileSync(join(dir, 'state'), 'same-size');
    writeFileSync(join(dir, 'unique'), 'aaaa');
  }
  const ref = ids[3];
  assert.deepEqual(
    coverage(root, ref),
    ids
      .slice(4)
      .reverse()
      .map((id, i) => ({
        id,
        files: 2,
        same: 0,
        changed: 1,
        absent: 1,
        firstSeen: i ? 0 : 2,
        bytes: i ? 0 : 13,
      })),
  );
  writeFileSync(join(session, 'checkpoints', ids[5], 'state'), 'aaaa');
  assert.equal(coverage(root, ref)[0].same, 1);
  assert.throws(() => coverage(root, ids[5]));
  writeFileSync(join(session, 'checkpoints', ref, 'state'), 'bbbb');
  assert.throws(() => coverage(root, ref), /mismatch/);
});
test('refuses quarantined paths and unlisted reference files', (t) => {
  const { root, session, ids } = fixture(t);
  const point = join(session, 'checkpoints', ids[4]);
  mkdirSync(point);
  mkdirSync(join(point, 'artex-report'));
  assert.throws(() => coverage(root, ids[0]), /Unexpected entry/);
  writeFileSync(join(session, 'checkpoints', ids[0], 'extra'), '');
  assert.throws(() => coverage(root, ids[0]), /mismatch/);
});
