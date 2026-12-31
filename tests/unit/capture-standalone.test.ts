import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pack } from '../../src/ops/checkpoint-pack.js';
import { drill } from '../../src/ops/capture-standalone.js';

test('independent reader recovers each point and rejects a substituted manifest, changed object or tail', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'gv-reader-'));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
  const point = 'ckpt-20261229195308836-b7dff79a';
  const data = Buffer.from('abc');
  const { manifestHash } = await pack(root, [
    { point, path: 'first', data },
    { point, path: 'empty', data: Buffer.alloc(0) },
    { point: point.slice(0, -1) + 'b', path: 'another', data },
  ]);
  assert.deepEqual(drill(root, manifestHash), {
    samples: 2,
    files: 3,
    objects: 2,
    logical: 6,
    stored: 3,
  });
  assert.throws(() => drill(root, 'a'.repeat(64)));
  const path = join(root, 'objects.bin');
  appendFileSync(path, 'x');
  assert.throws(() => drill(root, manifestHash));
  for (const input of ['abd', 'ab']) {
    writeFileSync(path, input);
    assert.throws(() => drill(root, manifestHash));
  }
});
