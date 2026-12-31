import test from 'node:test';
import assert from 'node:assert/strict';
import { inventory } from '../../src/ops/dependency-inventory.js';
function row(file: string, type = '100644 blob') {
  return type + ' ' + 'a'.repeat(40) + '\t' + file + '\0';
}
test('inventory records versioned inputs per ecosystem without following links or submodules', () => {
  const names = [
    'package.json',
    'bun.lockb',
    'a b/Cargo.lock',
    'go.sum',
    'Gemfile',
    'docs/á\nfile/requirements-dev.txt',
    'a.csproj',
    'build.gradle.kts',
  ];
  const data = inventory(
    names.map((x) => row(x)).join('') +
      row('fake-package.json') +
      row('link/go.mod', '120000 blob') +
      row('sub', '160000 commit'),
  );
  assert.deepEqual(
    data.entries.map((e) => e.path),
    names,
  );
  assert.deepEqual(
    Object.values(data.counts),
    names.map(() => 1),
  );
  assert.deepEqual(data.omitted, ['link/go.mod', 'sub']);
});
test('inventory rejects malformed data and tracked quarantine', () => {
  assert.throws(() => inventory('malformed'));
  assert.throws(() => inventory(row('apps/artex-report/file')));
});
