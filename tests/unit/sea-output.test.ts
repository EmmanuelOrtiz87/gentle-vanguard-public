import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { publishSea } from '../../src/infrastructure/build-sea.js';
test('only an injected staged executable can replace the previous SEA', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'gv-sea-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const old = join(root, 'old.exe'),
    next = join(root, 'new.exe'),
    blob = join(root, 'new.blob');
  const marker = 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2:1';
  writeFileSync(old, 'previous');
  writeFileSync(blob, 'payload');
  assert.throws(() => publishSea(0, next, blob, old));
  for (const data of ['node', marker, 'payload', marker + 'payload']) {
    writeFileSync(next, data);
    for (const status of [null, 1, 0]) {
      if (status === 0 && data === marker + 'payload') continue;
      assert.throws(() => publishSea(status, next, blob, old));
      assert.equal(readFileSync(old, 'utf8'), 'previous');
    }
  }
  assert.equal(publishSea(0, next, blob, old), marker.length + 7);
  assert.equal(readFileSync(old, 'utf8'), marker + 'payload');
});
