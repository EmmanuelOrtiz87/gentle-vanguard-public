import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdtempSync,
  existsSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  rmSync,
  unlinkSync,
} from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { runSync } from '../../src/core/run-command.js';
import { openApp, planApp } from '../../src/ops/app-on-demand.js';

test('on-demand app in an isolated partial clone with a local publication target', (t) => {
  const base = mkdtempSync(join(tmpdir(), 'gv-sparse-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const hooks = join(base, 'hooks'),
    remote = join(base, 'private.git'),
    seed = join(base, 'main'),
    work = join(base, 'session');
  mkdirSync(hooks);
  const git = (cwd: string, ...args: string[]) => {
    const result = runSync(
      'git',
      [
        '-c',
        'core.hooksPath=' + hooks,
        '-c',
        'user.name=Fixture',
        '-c',
        'user.email=fixture@example.invalid',
        '-c',
        'commit.gpgSign=false',
        ...args,
      ],
      {
        cwd,
        timeout: 30000,
        env: {
          GIT_CONFIG_GLOBAL: join(base, 'empty'),
          GIT_CONFIG_NOSYSTEM: '1',
          GIT_CONFIG_COUNT: '0',
          GIT_ALLOW_PROTOCOL: 'file',
          GIT_TERMINAL_PROMPT: '0',
          GIT_DIR: undefined,
          GIT_WORK_TREE: undefined,
          GIT_INDEX_FILE: undefined,
          GIT_OBJECT_DIRECTORY: undefined,
          GIT_ALTERNATE_OBJECT_DIRECTORIES: undefined,
        },
      },
    );
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  git(base, 'init', '--bare', '-b', 'main', remote);
  git(remote, 'config', 'uploadpack.allowFilter', 'true');
  git(base, 'init', '-b', 'main', seed);
  for (const app of ['alpha', 'beta']) {
    mkdirSync(join(seed, 'apps', app), { recursive: true });
    writeFileSync(join(seed, 'apps', app, 'app.txt'), app);
  }
  writeFileSync(join(seed, '.gitignore'), '*.local\n');
  git(seed, 'add', '.');
  git(seed, 'commit', '-m', 'fixture');
  git(seed, 'remote', 'add', 'origin', pathToFileURL(remote).href);
  git(seed, 'push', 'origin', 'main');
  const upstream = 'https://github.com/EmmanuelOrtiz87/gentle-vanguard.git';
  const local = pathToFileURL(remote).href;
  const isolated = (cwd: string, ...args: string[]) =>
    git(cwd, ...args.map((a) => (a === upstream ? local : a))).replace(local, upstream);
  mkdirSync(join(seed, '.runtime'));
  assert.throws(() => planApp(seed, '../beta', isolated), /Invalid/);
  assert.throws(() => planApp(seed, 'missing', isolated), /not found/);
  assert.equal(planApp(seed, 'alpha', isolated).files, 1);
  const space = (gb: number) => () => ({ bsize: 1024, bavail: gb * 1024 ** 2 });
  assert.throws(() => openApp(seed, 'alpha', isolated, space(99)), /headroom/);
  const pilot = openApp(seed, 'alpha', isolated, space(105));
  assert.equal(readFileSync(join(pilot.work, 'apps', 'alpha', 'app.txt'), 'utf8'), 'alpha');
  assert.equal(existsSync(join(pilot.work, 'apps', 'beta')), false);
  assert.equal(existsSync(join(pilot.work, '.gitignore')), false);
  git(base, 'clone', '--filter=blob:none', '--no-checkout', pathToFileURL(remote).href, work);
  git(work, 'sparse-checkout', 'set', '--cone', 'apps/alpha');
  git(work, 'checkout', 'main');
  const alpha = join(work, 'apps', 'alpha', 'app.txt');
  assert.equal(readFileSync(alpha, 'utf8'), 'alpha');
  assert.ok(!existsSync(join(work, 'apps', 'beta')));
  const other = git(seed, 'rev-parse', 'HEAD:apps/beta/app.txt');
  assert.ok(git(work, 'rev-list', '--objects', '--all', '--missing=print').includes('?' + other));
  const close = () => {
    assert.equal(
      git(work, 'status', '--porcelain=v1', '--ignored', '--untracked-files=all'),
      '',
      'local changes',
    );
    assert.equal(
      git(work, 'rev-parse', 'HEAD'),
      git(work, 'ls-remote', '--exit-code', 'origin', 'refs/heads/main').split(/\s/)[0],
      'unpublished',
    );
    git(work, 'sparse-checkout', 'set', '--cone');
  };
  writeFileSync(alpha, 'edited');
  assert.throws(close, /local changes/);
  git(work, 'add', 'apps/alpha/app.txt');
  git(work, 'commit', '-m', 'test: edit synthetic app');
  assert.throws(close, /unpublished/);
  const candidate = git(work, 'rev-parse', 'HEAD');
  git(seed, 'fetch', work, 'main');
  git(seed, 'merge', '--ff-only', candidate);
  git(seed, 'push', 'origin', 'main');
  for (const name of ['new.txt', 'state.local']) {
    const path = join(work, 'apps', 'alpha', name);
    writeFileSync(path, 'unique');
    assert.throws(close, /local changes/);
    unlinkSync(path);
  }
  close();
  assert.ok(!existsSync(alpha));
  git(work, 'sparse-checkout', 'set', '--cone', 'apps/alpha');
  assert.equal(readFileSync(alpha, 'utf8'), 'edited');
  assert.equal(git(remote, 'show', 'main:apps/beta/app.txt'), 'beta');
});
