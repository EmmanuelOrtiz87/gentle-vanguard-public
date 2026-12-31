import { capture } from '../../src/ops/checkpoint-capture.js';
import { mkdirSync } from 'node:fs';
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { mkdtempSync, rmSync, writeFileSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pack, verifyPack, recoverEntry } from '../../src/ops/checkpoint-pack.js';
function temp(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'gv-capture-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  return dir;
}
const a = { point: 'ckpt-20261229191924090-1c043ac8', path: 'one/a', data: Buffer.from('history') };
const b = { ...a, point: 'ckpt-20261229191924091-1c043ac9' };
test('one object for identical bytes across paths and checkpoints, restore empty file too', async (t) => {
  const dir = temp(t);
  const r = await pack(dir, [
    a,
    b,
    { ...a, path: 'other' },
    { ...b, path: 'empty', data: Buffer.alloc(0) },
  ]);
  assert.equal(r.logical, 21);
  assert.deepEqual(await recoverEntry(dir, r.manifestHash, b.point, 'empty'), Buffer.alloc(0));
  assert.deepEqual(await recoverEntry(dir, r.manifestHash, b.point, b.path), a.data);
  await assert.rejects(recoverEntry(dir, r.manifestHash, b.point, 'other'), /unavailable/);
  assert.deepEqual(await verifyPack(dir, r.manifestHash), { files: 4, objects: 2, stored: 7 });
  await assert.rejects(pack(dir, [a]), { code: 'EEXIST' });
  await assert.rejects(verifyPack(dir, '0'.repeat(64)), /Manifest/);
  appendFileSync(join(dir, 'objects.bin'), 'extra');
  await assert.rejects(verifyPack(dir, r.manifestHash), /Incomplete/);
});
test('changed bytes, lost objects and manifest changes are detected', async (t) => {
  for (const [name, value] of [
    ['objects.bin', 'histOry'],
    ['objects.bin', ''],
    ['capture.json', '{}'],
  ]) {
    const dir = temp(t);
    const r = await pack(dir, [a]);
    writeFileSync(join(dir, name), value);
    await assert.rejects(verifyPack(dir, r.manifestHash), /mismatch/);
  }
});
test('refuses ambiguous names, traversal and duplicate keys', async (t) => {
  for (const path of [
    '../escape',
    'AUX.txt',
    'a//b',
    'C:/x',
    'artex-report/x',
    'dir/name.',
    'foo:stream',
    'ONE/A',
  ])
    await assert.rejects(pack(temp(t), [a, { ...a, path }]));
});

test('captures only the approved cohort and verifies every path in a test round trip', async (t) => {
  const root = temp(t);
  mkdirSync(join(root, '.session', 'manifests'), { recursive: true });
  for (const item of [a, b]) {
    const dir = join(root, '.session', 'checkpoints', item.point, 'one');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'a'), item.data);
  }
  assert.throws(() => [...capture(root, [a.point])], /Inventory/);
  const dir = temp(t);
  const result = await pack(dir, capture(root, [b.point, a.point]));
  assert.equal(result.objects, 1);
  for (const x of [a, b])
    assert.deepEqual(await recoverEntry(dir, result.manifestHash, x.point, x.path), x.data);
});
