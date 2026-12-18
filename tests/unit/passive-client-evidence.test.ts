import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { zcodeCacheEvidence } from '../../src/integrations/passive-client-evidence.js';

test('ZCode compares totals without copying messages or counting duplicate requests', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'gv-cache-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const row = (requestId: string, read: number, total: number, write = 0) =>
    JSON.stringify({
      requestId,
      response: {
        text: 'private',
        usage: {
          inputTokens: 100,
          outputTokens: 10,
          cacheReadTokens: read,
          cacheWriteTokens: write,
          totalTokens: total,
        },
      },
    });
  writeFileSync(
    join(dir, 'model-io-fixture.jsonl'),
    [
      row('a', 0, 110),
      row('b', 20, 110),
      row('b', 20, 110),
      row('c', 20, 130),
      row('d', 20, 110, 5),
      row('e', -1, 110),
      '{',
    ].join('\n'),
  );
  assert.deepEqual(zcodeCacheEvidence(dir), {
    status: 'sampled',
    requests: 4,
    cacheReads: 3,
    included: 1,
    additive: 1,
    other: 1,
    skipped: 2,
  });
  assert.equal(zcodeCacheEvidence(null).status, 'unavailable');
  assert.equal(zcodeCacheEvidence(join(dir, 'missing')).status, 'unavailable');
});
