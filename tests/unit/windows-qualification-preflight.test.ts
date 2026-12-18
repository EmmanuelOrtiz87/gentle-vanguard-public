import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { inspectAsset, inspectWindows } from '../../src/cli/windows-qualification-preflight.js';

test('Home remains unsupported even with a launcher present', () => {
  assert.equal(
    inspectWindows('win32', 'Windows 11 Home', { SystemRoot: 'Windows' }, () => true).sandbox,
    'unsupported-home',
  );
});

test('Sandbox detection cannot authorize local execution', () => {
  for (const present of [true, false]) {
    assert.deepEqual(
      inspectWindows('win32', 'Windows 11 Pro', { SystemRoot: 'Windows' }, () => present),
      {
        sandbox: present ? 'binary-present' : 'not-detected',
        isolatedRunner: false,
      },
    );
  }
});

test('only a hosted Windows runner satisfies the existing isolation check', () => {
  const env = { GITHUB_ACTIONS: 'true', RUNNER_ENVIRONMENT: 'github-hosted' };
  assert.equal(inspectWindows('linux', '', env).isolatedRunner, false);
  assert.equal(inspectWindows('win32', 'Windows Server', env).isolatedRunner, true);
});

test('a digest mismatch remains distinct from missing and unreadable assets', () => {
  assert.equal(
    inspectAsset('setup', 'abc', () => 'abc'),
    'match',
  );
  assert.equal(
    inspectAsset('setup', 'abc', () => 'def'),
    'mismatch',
  );
  for (const code of ['ENOENT', 'EACCES']) {
    assert.equal(
      inspectAsset('setup', 'abc', () => {
        throw Object.assign(new Error(), { code });
      }),
      code === 'ENOENT' ? 'missing' : 'unreadable',
    );
  }
});
