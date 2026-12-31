import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, dirname, relative } from 'node:path';
import { tmpdir } from 'node:os';
import { createScriptLookup } from '../../src/tools/harness-doctor.js';

test('el diagnóstico solo indexa al faltar un script y distingue copias de referencias ambiguas', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'gv-script-refs-'));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
  for (const path of [
    'scripts/ok.ts',
    'skills/demo/scripts/here.ts',
    'other/scripts/moved.ts',
    '.tmp/copy/scripts/temp.ts',
    '.session/scripts/archive.ts',
    'apps/artex-report/scripts/draft.ts',
  ]) {
    const target = join(root, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, '');
  }
  const visited: string[] = [];
  const lookup = createScriptLookup(root, (dir) => {
    visited.push(relative(root, dir).replaceAll('\\', '/'));
    return readdirSync(dir, { withFileTypes: true });
  });
  assert.equal(lookup(['scripts/ok.ts']), true);
  assert.equal(lookup(['scripts/here.ts', 'skills/demo/scripts/here.ts']), true);
  assert.equal(visited.length, 0);
  assert.equal(lookup(['scripts/moved.ts']), 'other/scripts/moved.ts');
  for (const file of ['temp', 'archive', 'draft', 'absent'])
    assert.equal(lookup(['scripts/' + file + '.ts']), false);
  assert.equal(lookup(['apps/artex-report/scripts/draft.ts']), false);
  assert.equal(lookup(['.tmp/copy/scripts/temp.ts']), false);
  assert.equal(visited.filter((dir) => !dir).length, 1);
  assert.ok(!visited.some((dir) => /^(\.tmp|\.session|apps\/artex-report)/.test(dir)));
});
