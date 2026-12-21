import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sync, reference, addExport } from '../../src/ops/app-reference.mts';

test('references follow the index, preserve unrelated edits and reflect removals', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'gv-docs-'));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: dir, encoding: 'utf8', windowsHide: true });
  git('init', '-q');
  git('config', 'user.name', 'test');
  git('config', 'user.email', 'test@example.invalid');
  git('config', 'core.hooksPath', join(dir, 'disabled'));
  const file = (name: string, body: string) => writeFileSync(join(dir, name), body);
  mkdirSync(join(dir, 'apps', 'sample'), { recursive: true });
  const target = 'apps/sample/' + reference;
  file('apps/sample/package.json', '{"version":"1.0.0","scripts":{"dev":"hidden"}}');
  git('add', 'apps');
  file('apps/sample/package.json', '{"scripts":{"preview":"private"}}');
  sync(dir, '--staged');
  const initial = git('show', ':' + target);
  assert.match(initial, /npm run dev/);
  assert.doesNotMatch(initial, /private|preview|hidden/);
  sync(dir, '--check');
  git('commit', '-qm', 'first');
  git('add', 'apps/sample/package.json');
  assert.throws(() => sync(dir, '--check'), /pendientes/);
  sync(dir, '--staged');
  const second = git('show', ':' + target);
  assert.match(second, /Se retiró .*npm run dev/);
  assert.match(second, /Se incorporó .*npm run preview/);
  sync(dir, '--check');
  file(target, 'manual');
  file('apps/sample/start.ts', 'export {}');
  git('add', 'apps/sample/start.ts');
  assert.throws(() => sync(dir, '--staged'), /protegidos/);
  assert.equal(readFileSync(join(dir, target), 'utf8'), 'manual');
});

test('an independent export and a direct commit derive the same manual', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'gv-reference-'));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: dir, encoding: 'utf8', windowsHide: true });
  git('init', '-q');
  git('config', 'core.hooksPath', join(dir, 'disabled'));
  writeFileSync(join(dir, 'README.md'), '# Local\n\n## Install\n');
  writeFileSync(join(dir, 'server.ts'), "app.get('/status', handler);\n");
  git('add', '.');
  sync(dir, '--staged', 'Local');
  const first = git('show', ':' + reference);
  assert.match(first, /GET \/status/);
  assert.doesNotMatch(first, /GentleVanguard|apps\//);
  git('-c', 'user.name=test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'initial');
  const index = join(dir, '.git', 'index');
  git('rm', '-q', '--cached', reference);
  addExport(dir, index, 'Local');
  assert.equal(git('show', ':' + reference), first);
  sync(dir, '--check', 'Local');
});
