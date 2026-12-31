import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { history } from '../../src/tools/local-history.js';
test('multi-run evidence excludes conflicts and copies, separates skipped tasks and ignores raw fields', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'gv-history-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const now = Date.now();
  const read = () => history(root, now);
  assert.equal(read().status, 'unavailable');
  const dir = join(root, '.runtime', 'local-reliability');
  mkdirSync(dir, { recursive: true });
  const write = (age: number, stop = false, model = 'qwen2.5-coder:7b') => {
    const attempts = Array.from({ length: 12 }, (_, i) => ({
      index: Math.floor(i / 3),
      mode: ['plain', 'schema', 'extract'][i % 3],
      state: stop ? (i ? 'skipped' : 'timeout') : 'verified',
    }));
    writeFileSync(
      join(dir, randomUUID() + '.json'),
      JSON.stringify({
        generatedAt: new Date(now - age).toISOString(),
        attempts,
        model,
        raw: 'private',
      }),
    );
  };
  write(2, false, 'lfm24:latest');
  write(8 * 86400000);
  write(-1);
  assert.equal(read().status, 'empty');
  write(5);
  write(5, true);
  write(4);
  write(4);
  write(3, true);
  const result = read();
  if (result.status !== 'observed') assert.fail();
  assert.deepEqual([result.runs, result.excluded, result.conflicts, result.copies], [2, 3, 2, 1]);
  assert.deepEqual(
    result.byMode.map((r) => [r.attempted, r.verified, r.skipped, r.perfectRuns]),
    [
      [5, 4, 3, 1],
      [4, 4, 4, 1],
      [4, 4, 4, 1],
    ],
  );
  assert.doesNotMatch(JSON.stringify(result), /private|lfm/);
  for (let i = 0; i < 249; i++) write(i + 100);
  assert.equal(read().status, 'unavailable');
});
