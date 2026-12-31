import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compareInstallerTrees } from '../../src/release/compare-installer-trees.js';
test('installer extraction identity never establishes provenance', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'gv-tree-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const [a, b] = ['ref', 'real'].map((s) => join(dir, s));
  for (const root of [a, b]) {
    mkdirSync(join(root, '$PLUGINSDIR'), { recursive: true });
    for (const path of [
      'package.json',
      'VERSION',
      'bootstrap.cmd',
      'repair.cmd',
      'pnpm-lock.yaml',
      'other.txt',
      '$PLUGINSDIR/modern-wizard.bmp',
      '$PLUGINSDIR/nsDialogs.dll',
      '$PLUGINSDIR/nsExec.dll',
      '$PLUGINSDIR/System.dll',
    ])
      writeFileSync(join(root, path), 'fixture');
  }
  const read = () => compareInstallerTrees(a, b);
  assert.throws(() => compareInstallerTrees(a, a), /independent/);
  assert.equal(read().integrity, 'equal');
  assert.equal(read().provenance, 'not-established');
  for (const root of [a, b]) {
    mkdirSync(join(root, 'config'));
    writeFileSync(join(root, 'config/upstream-watch.json'), 'reviewed');
  }
  assert.equal(read().policy.status, 'no-path-findings');
  for (const path of [
    'docs/marketing/Archive/internal.md',
    'config/private.json',
    'docs/presentations/decks/build/internal.PS1',
  ]) {
    for (const root of [a, b]) {
      mkdirSync(join(root, path, '..'), { recursive: true });
      writeFileSync(join(root, path), 'internal');
    }
    assert.equal(read().integrity, 'equal');
    assert.equal(read().policy.status, 'excluded');
    assert.deepEqual(read().policy.excluded, [path]);
    for (const root of [a, b]) unlinkSync(join(root, path));
  }
  writeFileSync(join(b, '$PLUGINSDIR/System.dll'), 'changed');
  assert.equal(read().resources.matches, 3);
  assert.equal(read().integrity, 'different');
  assert.deepEqual(read().payload.differences, []);
  writeFileSync(join(b, 'bootstrap.cmd'), 'changed');
  unlinkSync(join(b, 'other.txt'));
  writeFileSync(join(b, 'extra.txt'), 'added');
  assert.deepEqual(read().payload.differences, ['bootstrap.cmd', 'extra.txt', 'other.txt']);
  mkdirSync(join(b, 'docs/marketing'), { recursive: true });
  writeFileSync(join(b, 'docs/marketing/demo.md'), 'demo');
  assert.equal(read().policy.status, 'review');
  writeFileSync(join(b, '.env'), 'fake');
  assert.equal(read().policy.status, 'excluded');
  unlinkSync(join(b, 'repair.cmd'));
  assert.throws(read, /Incomplete/);
});
