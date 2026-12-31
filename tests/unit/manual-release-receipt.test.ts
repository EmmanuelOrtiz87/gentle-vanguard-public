import { test } from 'node:test';
import assert from 'node:assert/strict';
import { previousReleaseTag, releaseEvidence } from '../../src/ops/release-manual.js';

test('select the next stable tag in Git creation order on Windows and Unix', () => {
  for (const eol of ['\r\n', '\n']) {
    const tags = ['v5.0.0', 'archive/old', 'v4.2.1', 'v4.2.0-rc', 'v4x2x0', 'v4.2.0'].join(eol);
    assert.equal(previousReleaseTag(tags, 'v4.2.1'), 'v4.2.0');
    assert.equal(previousReleaseTag(tags, 'v4.2.0'), undefined);
    assert.throws(() => previousReleaseTag(tags, 'v4.1.0'), /v4.1.0/);
  }
});

test('manual notes identify the verified RDD receipt without claiming a gate score', () => {
  const sha = 'a'.repeat(40);
  const tree = 'b'.repeat(40);
  const receipt = { id: 'rcpt-02546813', approved: true, candidateHash: sha, candidate: { tree } };
  for (const id of [receipt.id, 'rcpt-ada4542a-f138-48e8-8f95-4fdb1f01175a']) {
    const note = releaseEvidence({ ...receipt, id }, sha, tree);
    assert.ok(note?.includes(id) && note.includes(sha) && note.includes(tree));
    assert.doesNotMatch(note, /18\/18|delivery:gate/);
  }
  for (const id of [null, undefined, 1, '', 'rcpt-', 'rcpt-02546813\n# extra', 'other']) {
    assert.equal(releaseEvidence({ ...receipt, id }, sha, tree), null);
  }
  assert.equal(releaseEvidence({ ...receipt, approved: false }, sha, tree), null);
  assert.equal(releaseEvidence(receipt, tree, tree), null);
  assert.equal(releaseEvidence(receipt, sha, sha), null);
  assert.equal(releaseEvidence({ ...receipt, candidate: null }, sha, tree), null);
});
