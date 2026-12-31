import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { installedLocks } from '../../src/ops/installed-locks.js';

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'gv-lock-test-'));
  const write = (path: string, data: unknown) =>
    writeFileSync(join(root, path), JSON.stringify(data));
  const dep = { name: 'demo', version: '2.0.0' };
  const pkg = { dependencies: { demo: '^1' } };
  const install = () => {
    mkdirSync(join(root, 'node_modules/demo'), { recursive: true });
    write('node_modules/demo/package.json', dep);
  };
  write('package.json', pkg);
  return { root, write, dep, pkg, install };
}
test('rejects invalid names and a workspace link replaced by a copy', () => {
  const { root, write, install } = fixture();
  const lock = join(root, 'pnpm-lock.yaml');
  write('pnpm-lock.yaml', {
    importers: { '.': { dependencies: { demo: { specifier: '^1', version: 'link:local' } } } },
  });
  install();
  mkdirSync(join(root, 'local'));
  write('local/package.json', { name: 'demo', version: '2.0.0' });
  assert.throws(() => installedLocks(root, lock), /Unexpected link/);
  for (const name of ['../demo', '@demo/..', 'a/b', '@a/b/c', '@demo', 'demo\\x']) {
    write('package.json', { dependencies: { [name]: '^1' } });
    assert.throws(() => installedLocks(root, lock), /Invalid package name/);
  }
});

test('reads the installed version with an explicit pnpm override and refuses drift', () => {
  const { root, write, install } = fixture();
  const lock = join(root, 'pnpm-lock.yaml');
  const check = () => installedLocks(root, lock);
  const importers = {
    '.': { dependencies: { demo: { specifier: '2.0.0', version: '2.0.0(peer@1.2.3)' } } },
  };
  write('pnpm-lock.yaml', { importers });
  install();
  assert.throws(check, /Stale importer/);
  write('pnpm-lock.yaml', { importers, overrides: { demo: '2.0.0' } });
  assert.equal(check().rows[0].version, '2.0.0');
  write('node_modules/demo/package.json', { name: 'demo', version: '2.1.0' });
  assert.throws(check, /Lock mismatch/);
});
test('checks hoisted npm workspace versions and rejects mismatching package names', () => {
  const { root, write, dep, pkg, install } = fixture();
  write('package.json', { workspaces: ['ui'] });
  mkdirSync(join(root, 'ui'));
  write('ui/package.json', pkg);
  write('package-lock.json', { packages: { ui: pkg, 'node_modules/demo': dep } });
  const check = () => installedLocks(root, join(root, 'package-lock.json'));
  assert.throws(check, /Missing direct dependency/);
  install();
  assert.equal(check().importers, 2);
  write('node_modules/demo/package.json', { ...dep, name: 'other' });
  assert.throws(check, /Lock mismatch/);
});
test('cannot resolve from an ancestor or accept an empty install or a foreign importer', () => {
  const { root, write, install, pkg } = fixture();
  install();
  const sub = join(root, 'project');
  mkdirSync(sub);
  write('project/package.json', pkg);
  const lock = join(sub, 'package-lock.json');
  write('project/package-lock.json', { packages: { '.': pkg } });
  assert.throws(() => installedLocks(sub, lock), /Missing direct/);
  write('project/package.json', { workspaces: ['../other'] });
  assert.throws(() => installedLocks(sub, lock), /Outside isolated/);
  write('project/package.json', {});
  assert.throws(() => installedLocks(sub, lock), /No installed direct/);
});
