import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, symlinkSync, linkSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { auditRestoreMap, compareRestoreMaps } from '../../src/ops/restore-map-audit.js';

const id = 'ckpt-20261230000000000-12345678';
const first = { path: 'a', size: 3, sha256: createHash('sha256').update('abc').digest('hex') };
const second = { ...first, path: 'nested\\b' };
const manifest = { checkpointId: id, files: [first, second], count: 2, totalSize: 6 };
test('a hard link is shared and equal counts do not imply identical coverage', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'gv-pair-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, '.session'));
  writeFileSync(join(root, source), 'abc');
  linkSync(join(root, source), join(root, '.session/link'));
  writeFileSync(join(root, '.session/other'), 'abc');
  const compare = (other: unknown) => compareRestoreMaps(root, manifest, partial, other);
  const linked = await compare({ ...partial, verified: [{ ...first, source: '.session/link' }] });
  assert.equal(linked.sharedFiles, 1);
  const different = await compare({
    id,
    missing: [first],
    verified: [{ ...second, source: '.session/other' }],
  });
  assert.equal(different.sharedFiles, 0);
  assert.equal(different.uncovered, 1);
});
const source = '.session/copy';
const partial = { id, verified: [{ ...first, source }], missing: [second] };
test('count logical files separately and recheck stored bytes on each audit', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'gv-map-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, '.session'));
  const file = join(root, source);
  assert.deepEqual((await auditRestoreMap(root, manifest, partial)).invalid, [0]);
  writeFileSync(file, 'abc');
  assert.deepEqual(await auditRestoreMap(root, manifest, partial), {
    checkpointId: id,
    total: 2,
    verified: 1,
    bytes: 3,
    sources: 1,
    missing: 1,
    invalid: [],
  });
  const full = { id, verified: manifest.files.map((r) => ({ ...r, source })), missing: [] };
  assert.equal((await auditRestoreMap(root, manifest, full)).bytes, 6);
  writeFileSync(file, 'xyz');
  assert.deepEqual((await auditRestoreMap(root, manifest, full)).invalid, [0, 1]);
  mkdirSync(join(root, 'other'));
  writeFileSync(join(root, 'other/copy'), 'abc');
  symlinkSync(join(root, 'other'), join(root, '.session/link'), 'junction');
  assert.deepEqual(
    (
      await auditRestoreMap(root, manifest, {
        ...partial,
        verified: [{ ...first, source: '.session/link/copy' }],
      })
    ).invalid,
    [0],
  );
});
test('reject omissions, duplicate paths, altered identity, sizes and escapes', async () => {
  const audit = (input: unknown) => auditRestoreMap(process.cwd(), manifest, input);
  for (const missing of [
    [],
    [first],
    [{ ...second, size: 4 }],
    [{ ...second, sha256: '0'.repeat(64) }],
  ])
    await assert.rejects(audit({ ...partial, missing }));
  await assert.rejects(audit({ ...partial, id: id.replace('78', '00') }));
  for (const source of [
    '.session/../outside',
    '.session/x:stream',
    '/tmp/file',
    'file',
    '.session\\..\\escape',
  ])
    await assert.rejects(audit({ ...partial, verified: [{ ...first, source }] }));
  await assert.rejects(auditRestoreMap(process.cwd(), { ...manifest, totalSize: 5 }, partial));
});
