import { test, type TestContext } from 'node:test';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import {
  existsSync,
  cpSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
  readdirSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSync } from '../../src/core/run-command.js';
import {
  captureDistribution,
  rehearseDistribution,
  restoreDistribution,
} from '../../src/release/distribution-recovery.js';

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'gv restore '));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const source = join(root, 'source'),
    vault = join(root, 'vault'),
    site = join(root, 'site');
  for (const path of [source, site]) mkdirSync(path);
  const git = (...args: string[]) => {
    const r = runSync('git', args, { cwd: source });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  git('init');
  git('remote', 'add', 'origin', 'https://github.com/EmmanuelOrtiz87/gentle-vanguard.git');
  writeFileSync(join(source, 'VERSION'), '1.0.0\n');
  git('add', 'VERSION');
  const tree = git('write-tree');
  const sha = git(
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@example.invalid',
    'commit-tree',
    tree,
    '-m',
    'fixture',
  );
  git('update-ref', 'HEAD', sha);
  return { root, source, vault, site, git, sha };
}

test('product capture rejects version drift, a replaced installer and a dirty source', (t) => {
  const { source, vault, site: artifact, sha } = fixture(t);
  const request = {
    source,
    vault,
    artifact,
    sha,
    target: 'EmmanuelOrtiz87/gentle-vanguard-public',
  };
  const exe = 'Gentle-Vanguard.exe';
  writeFileSync(join(artifact, exe), 'fixture');
  const digest = createHash('sha256').update('fixture').digest('hex');
  writeFileSync(join(artifact, exe + '.sha256'), digest + '  ' + exe + '\n');
  writeFileSync(join(artifact, 'VERSION'), '1.0.0');
  const pkg = join(artifact, 'package.json');
  writeFileSync(pkg, '{"version":"1.0.1"}');
  assert.throws(() => captureDistribution(request), /version/);
  writeFileSync(pkg, '{"version":"1.0.0"}');
  assert.equal(captureDistribution(request).files.length, 4);
  writeFileSync(join(artifact, exe), 'changed');
  assert.throws(() => captureDistribution(request), /checksum/);
  writeFileSync(join(source, 'untracked'), 'private');
  assert.throws(() => captureDistribution(request), /clean source/);
});

test('replay preserves raw bytes even when the staged Git tree is identical', (t) => {
  const { root, source, vault, site, git, sha } = fixture(t);
  const target = 'gentlevanguard/gentlevanguard.github.io';
  const request = { vault, source, sha, target, artifact: site };
  mkdirSync(join(site, 'academy'));
  writeFileSync(join(site, 'academy/index.html'), 'academy');
  writeFileSync(join(site, '.gitattributes'), '*.html text eol=lf\n');
  const entry = join(site, 'index.html');
  writeFileSync(entry, 'page\r\n');
  assert.throws(() => captureDistribution({ ...request, sha: '0'.repeat(40) }));
  assert.throws(() => captureDistribution({ ...request, target: 'other/other' }));
  assert.throws(() =>
    captureDistribution({ ...request, target: 'EmmanuelOrtiz87/gentle-vanguard-public' }),
  );
  const a = captureDistribution(request);
  assert.equal(captureDistribution(request).id, a.id);
  const count = readdirSync(join(vault, 'objects')).length;
  writeFileSync(entry, 'page\n');
  const b = captureDistribution(request);
  assert.equal(readdirSync(join(vault, 'objects')).length, count + 1);
  assert.notEqual(a.id, b.id);
  assert.equal(a.tree, b.tree);
  const repeat = join(root, 'repeat');
  const output = join(root, 'rollback');
  cpSync(site, repeat, { recursive: true });
  assert.throws(() => rehearseDistribution(request, site, a.id, output), /separate exports/);
  const result = rehearseDistribution(request, repeat, a.id, output);
  assert.equal(result.id, b.id);
  assert.equal(readFileSync(join(output, 'previous/index.html'), 'utf8'), 'page\r\n');
  assert.equal(readFileSync(join(output, 'current/index.html'), 'utf8'), 'page\n');
  writeFileSync(join(repeat, 'index.html'), 'changed');
  assert.throws(
    () => rehearseDistribution(request, repeat, a.id, join(root, 'changed')),
    /differs/,
  );
  git('remote', 'set-url', 'origin', 'https://github.com/other/gentle-vanguard.git');
  assert.throws(() => captureDistribution(request), /source repository/);
  rmSync(site, { recursive: true });
  const dest = join(root, 'recovered');
  const restore = () => restoreDistribution(vault, a.id, target, dest);
  assert.throws(() => restoreDistribution(vault, a.id, 'other/other', dest));
  assert.ok(!existsSync(dest));
  restore();
  assert.equal(readFileSync(join(dest, 'index.html'), 'utf8'), 'page\r\n');
  assert.throws(restore);
  const missing = join(root, 'failed');
  writeFileSync(join(vault, 'objects', a.files[0][1]), 'tampered');
  assert.throws(() => restoreDistribution(vault, a.id, target, missing));
  assert.ok(!existsSync(missing));
  writeFileSync(join(vault, a.id + '.json'), '{}');
  assert.throws(() => restoreDistribution(vault, a.id, target, missing));
});
