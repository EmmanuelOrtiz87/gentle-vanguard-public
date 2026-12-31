import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { createCheckpoint } from '../../src/ops/checkpoint-manager.js';
import { compareCheckpoints } from '../../src/ops/checkpoint-comparison.js';

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'gv-compare-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, '.session'),
    store = join(dir, 'checkpoints');
  mkdirSync(join(dir, 'nested'), { recursive: true });
  writeFileSync(join(dir, 'nested', 'file'), 'A');
  createCheckpoint(root, { checkpointId: 'ckpt-ref', prune: false });
  const pending = join(store, 'ckpt-old');
  mkdirSync(pending);
  return { root, pending, dir, store };
}

test('matches content after rename and counts distinct missing versions without writing', async (t) => {
  const { root, pending, dir } = fixture(t);
  writeFileSync(join(pending, 'renamed'), 'A');
  writeFileSync(join(pending, 'file'), 'B');
  writeFileSync(join(pending, 'copy'), 'B');
  const result = await compareCheckpoints(root);
  assert.deepEqual(result.references, ['ckpt-ref']);
  assert.equal(result.distinctUnmatched, 1);
  assert.equal(result.unmatchedBytes, 1);
  assert.equal(result.folders[0].entries.length, 3);
  assert.equal(result.folders[0].entries.filter((e) => e.match).length, 1);
  assert.deepEqual(readdirSync(join(dir, 'manifests')), ['ckpt-ref.json']);
  assert.equal(readdirSync(pending).length, 3);
});
test('a corrupt reference cannot establish redundancy', async (t) => {
  const { root, store } = fixture(t);
  writeFileSync(join(store, 'ckpt-ref', 'nested', 'file'), 'B');
  await assert.rejects(compareCheckpoints(root), /Mismatch/);
});
test('refuses to follow directory links', async (t) => {
  const { root, pending } = fixture(t);
  symlinkSync(root, join(pending, 'redirect'), 'junction');
  await assert.rejects(compareCheckpoints(root), /regular file|physical directory/);
});
test('rejects malformed receipts instead of silently reclassifying them', async (t) => {
  const { root, dir } = fixture(t);
  writeFileSync(join(dir, 'manifests', 'ckpt-old.json'), '{}');
  await assert.rejects(compareCheckpoints(root), /Invalid manifest/);
});
