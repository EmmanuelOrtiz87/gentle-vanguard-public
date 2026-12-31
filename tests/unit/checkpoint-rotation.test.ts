import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  rmSync,
  existsSync,
  linkSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCheckpoint } from '../../src/ops/checkpoint-manager.js';
import { capture, recover, rotation, retireVerified } from '../../src/ops/checkpoint-rotation.js';
test('ordinary creation and session cleanup cannot rotate checkpoints by count', () => {
  const { scripts } = JSON.parse(
    readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
  );
  assert.match(scripts['checkpoint:create'], / --no-prune\b/);
  for (const task of ['dry-run', 'prune'])
    assert.match(scripts['session:retention:' + task], / --keep-checkpoints\b/);
});
const at = '2026-01-01T00:00:04Z';
test('retire only verified contents and reconstruct after removal', (t) => {
  const { root, session, ids } = fixture(t);
  const id = ids[0],
    { indexHash } = capture(root, id);
  assert.throws(() => retireVerified(root, at, id, '0'.repeat(64)));
  const pinned = capture(root, ids[4]);
  assert.throws(() => retireVerified(root, at, pinned.id, pinned.indexHash), /Protected/);
  retireVerified(root, at, id, indexHash);
  assert.ok(!existsSync(join(session, 'checkpoints', id)));
  const target = recover(root, id, indexHash.toUpperCase());
  assert.equal(readFileSync(join(target, 'notes', 'test.txt'), 'utf8'), '0');
  retireVerified(root, at, id, indexHash, true);
  assert.ok(!existsSync(target));
});
test('retention stops on changed source or damaged blob', (t) => {
  const { root, session, ids } = fixture(t);
  for (const i of [0, 2]) {
    const id = ids[i],
      { indexHash } = capture(root, id);
    const directory = join(session, 'checkpoints', id);
    const m = JSON.parse(readFileSync(join(session, 'manifests', id + '.json'), 'utf8'));
    writeFileSync(
      i === 0
        ? join(directory, 'notes', 'test.txt')
        : join(session, 'snapshots', 'checkpoint-content-v1', m.files[0].sha256),
      'X',
    );
    assert.throws(() => retireVerified(root, at, id, indexHash), /mismatch/);
    assert.ok(existsSync(join(directory, 'notes', 'test.txt')));
  }
});
function fixture(t: import('node:test').TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'gv-rotation-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const session = join(root, '.session');
  mkdirSync(join(session, 'notes'), { recursive: true });
  const ids: string[] = [];
  for (let i = 0; i < 10; i++) {
    const id = 'ckpt-2026010100000000' + i + '-aaaabbbb';
    writeFileSync(join(session, 'notes', 'test.txt'), String(i));
    const m = createCheckpoint(root, {
      checkpointId: id,
      label: i === 1 ? 'manual' : 'pre-session-start',
      prune: false,
    });
    m.createdAt = '2026-01-01T00:00:0' + i + 'Z';
    writeFileSync(join(session, 'manifests', id + '.json'), JSON.stringify(m));
    ids.push(id);
  }
  return { root, session, ids };
}
test('rotation pins recent, manual, incomplete and release checkpoints', (t) => {
  const { root, session, ids } = fixture(t);
  mkdirSync(join(session, 'checkpoints', 'unknown'));
  const partial = 'ckpt-20260101000000999-ffffffff';
  mkdirSync(join(session, 'checkpoints', partial));
  const warning = t.mock.method(console, 'warn');
  const plan = rotation(root, '2026-01-01T00:00:04Z');
  assert.deepEqual(plan.candidates, [ids[2], ids[0]]);
  assert.deepEqual(plan.excluded.sort(), [partial, 'unknown']);
  assert.equal(warning.mock.callCount(), 0);
  assert.throws(() => rotation(root, 'today'));
  assert.throws(() => capture(root, ids[1]));
  assert.throws(() => capture(root, '../x'));
});
test('round trip preserves snapshots and refuses overwritten output', (t) => {
  const { root, session, ids } = fixture(t);
  const { indexHash } = capture(root, ids[0]);
  assert.equal(capture(root, ids[0]).indexHash, indexHash);
  assert.throws(() => recover(root, ids[0], 'bad'));
  const restored = recover(root, ids[0], indexHash);
  assert.equal(readFileSync(join(restored, 'notes', 'test.txt'), 'utf8'), '0');
  assert.ok(existsSync(join(session, 'checkpoints', ids[0])));
  assert.throws(() => recover(root, ids[0], indexHash));
});
test('extra files, shared files and changed bytes fail closed', (t) => {
  const { root, session, ids } = fixture(t);
  const path = (i: number) => join(session, 'checkpoints', ids[i], 'notes', 'test.txt');
  writeFileSync(path(0), 'x');
  writeFileSync(path(2) + '.extra', 'unexpected');
  linkSync(path(3), join(root, 'other'));
  for (const i of [0, 2, 3]) assert.throws(() => capture(root, ids[i]));
});
test('damaged content is not restored', (t) => {
  const { root, session, ids } = fixture(t);
  const { indexHash } = capture(root, ids[0]);
  const m = JSON.parse(readFileSync(join(session, 'manifests', ids[0] + '.json'), 'utf8'));
  writeFileSync(join(session, 'snapshots', 'checkpoint-content-v1', m.files[0].sha256), 'x');
  assert.throws(() => recover(root, ids[0], indexHash), /mismatch/);
});
