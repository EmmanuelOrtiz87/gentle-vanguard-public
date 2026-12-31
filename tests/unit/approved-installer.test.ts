import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { join, basename } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtempSync, writeFileSync, mkdirSync, rmSync, readFileSync, existsSync } from 'node:fs';
import { runSync } from '../../src/core/run-command.js';
import { prepareInstaller, verifyInstallerOutput } from '../../src/release/approved-installer.js';

test('isolate approved Git blobs even when active files and dist disagree', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'gv approved '));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args: string[]) => {
    const result = runSync('git', args, { cwd: root });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  git('init');
  writeFileSync(join(root, 'package.json'), '{"version":"1.0.0"}');
  writeFileSync(join(root, 'VERSION'), '1.0.0');
  mkdirSync(join(root, 'src/cli'), { recursive: true });
  writeFileSync(join(root, 'src/cli/create-installer.ts'), 'approved');
  const id = createHash('sha256').update('verified').digest('hex');
  const media = join(root, '.git/lfs/objects', id.slice(0, 2), id.slice(2, 4));
  mkdirSync(media, { recursive: true });
  writeFileSync(
    join(root, 'src/sample.dat'),
    `version https://git-lfs.github.com/spec/v1\noid sha256:${id}\nsize 8\n`,
  );
  git('add', '.');
  const tree = git('write-tree');
  const sha = git(
    '-c',
    'user.name=Fixture',
    '-c',
    'user.email=fixture@example.invalid',
    'commit-tree',
    tree,
    '-m',
    'test',
  );
  writeFileSync(join(root, 'src/cli/create-installer.ts'), 'dirty');
  writeFileSync(join(root, 'src/internal.ts'), 'untracked');
  mkdirSync(join(root, 'dist'));
  writeFileSync(join(root, 'dist/Gentle-Vanguard-Setup-1.0.0.exe'), 'prior');
  assert.throws(() => prepareInstaller(root, sha, sha, '1.0.0'), /tree/);
  writeFileSync(join(media, id), 'modified');
  assert.throws(() => prepareInstaller(root, sha, tree, '1.0.0'), /Unverified LFS/);
  writeFileSync(join(media, id), 'verified');
  assert.throws(() => prepareInstaller(root, sha, tree, '1.0.1'), /version/);
  const dir = prepareInstaller(root, sha, tree, '1.0.0');
  assert.equal(readFileSync(join(dir, 'src/sample.dat'), 'utf8'), 'verified');
  assert.equal(readFileSync(join(dir, 'src/cli/create-installer.ts'), 'utf8'), 'approved');
  assert.ok(!existsSync(join(dir, 'src/internal.ts')));
  assert.ok(!existsSync(join(dir, 'dist')));
  assert.throws(() => verifyInstallerOutput(dir, '1.0.0', 0));
  assert.equal(git('write-tree'), tree);
});

test('only a successful build with matching bytes and checksum name qualifies', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'gv-output-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'dist'));
  const file = join(dir, 'dist/Gentle-Vanguard-Setup-1.0.0.exe');
  const data = Buffer.alloc(1024);
  data.write('MZ');
  data.writeUInt32LE(128, 60);
  data.write('PE', 128);
  data.write('NullsoftInst', 520);
  const digest = createHash('sha256').update(data).digest('hex');
  const check = (status: number | null = 0) => verifyInstallerOutput(dir, '1.0.0', status);
  writeFileSync(file, data);
  assert.throws(() => check());
  writeFileSync(file + '.sha256', digest + '  other.exe');
  assert.throws(() => check());
  writeFileSync(file + '.sha256', digest + '  ' + basename(file) + '\n');
  assert.throws(() => check(null));
  assert.throws(() => check(1));
  assert.deepEqual(check(), [file, file + '.sha256']);
  data[900] = 1;
  writeFileSync(file, data);
  assert.throws(() => check());
  data.fill(0, 520);
  writeFileSync(file, data);
  writeFileSync(
    file + '.sha256',
    createHash('sha256').update(data).digest('hex') + '  ' + basename(file),
  );
  assert.throws(() => check());
});
