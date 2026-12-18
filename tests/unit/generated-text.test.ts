import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, statSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writeGeneratedText } from '../../src/core/generated-text.ts';

test('generation skips identical output and timestamp-only updates but persists body changes', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'gv-generated-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'report.md');
  const stamp = /^generated: \d+$/m;
  writeGeneratedText(path, 'generated: 1\nA', stamp);
  utimesSync(path, 1, 1);
  writeGeneratedText(path, 'generated: 1\nA');
  writeGeneratedText(path, 'generated: 2\nA', stamp);
  assert.equal(statSync(path).mtimeMs, 1000);
  assert.equal(readFileSync(path, 'utf8'), 'generated: 1\nA');
  writeGeneratedText(path, 'generated: 3\nB', stamp);
  assert.equal(readFileSync(path, 'utf8'), 'generated: 3\nB');
});
