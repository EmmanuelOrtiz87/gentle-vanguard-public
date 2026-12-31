import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { findCopies } from '../../src/ops/checkpoint-copies.js';

test('match only intact local contents across dated manifests, including duplicates', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'gv-copies-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, '.session/manifests');
  mkdirSync(dir, { recursive: true });
  const target = { size: 3, sha256: createHash('sha256').update('abc').digest('hex') };
  const request = { missing: [target, target, { ...target, size: 4 }] };
  const id = 'ckpt-20261230000000000-12345678';
  const base = join(root, '.session/checkpoints', id);
  mkdirSync(base, { recursive: true });
  writeFileSync(join(base, 'wrong'), 'abd');
  writeFileSync(join(base, '../outside'), 'abc');
  writeFileSync(join(base, 'renamed'), 'abc');
  const body = JSON.stringify({
    checkpointId: id,
    files: ['../outside', 'gone', 'wrong', 'renamed'].map((path) => ({ ...target, path })),
  });
  writeFileSync(join(dir, id + '.json'), body);
  const corrupt = 'ckpt-20261230000000000-abcdef12';
  writeFileSync(join(dir, corrupt + '.json'), '{');
  const result = await findCopies(root, request);
  assert.deepEqual(
    result.matches,
    [0, 1].map((index) => ({ index, checkpointId: id, fileIndex: 3 })),
  );
  assert.equal(result.remaining, 1);
  assert.equal((await findCopies(root, request, id)).remaining, 3);
  assert.equal(result.issues.length, 1);
  assert.equal(result.issues[0].checkpointId, corrupt);
  assert.equal(readFileSync(join(dir, id + '.json'), 'utf8'), body);
  assert.equal(readFileSync(join(base, 'wrong'), 'utf8'), 'abd');
  await assert.rejects(findCopies(root, { missing: [{}] }));
});
