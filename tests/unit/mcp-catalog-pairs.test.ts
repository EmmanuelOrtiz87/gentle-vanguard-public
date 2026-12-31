import test from 'node:test';
import assert from 'node:assert/strict';
import { measurePairs } from '../../src/tools/mcp-catalog-pairs.js';

test('alternates equal work with two or one actual processes', async () => {
  let pid = 0;
  const counts: number[] = [];
  const r = await measurePairs((n) => {
    counts.push(n);
    pid++;
    return Promise.resolve(
      Array.from({ length: n }, () => ({ pid, tools: [{ name: 'a' }], listMs: 1 })),
    );
  });
  assert.deepEqual(counts, [1, 1, 2, 2, 1, 1, 1, 1, 2, 2, 1, 1, 1, 1, 2]);
  assert.equal(r.errors, 0);
  assert.equal(r.deltaMs?.differences.length, 5);
});
test('rejects a changed schema, empty list, same PID or failed request without reporting speed', async () => {
  for (const fault of ['schema', 'empty', 'pid', 'timeout']) {
    let id = 0;
    const r = await measurePairs(async (n) => {
      if (fault === 'timeout') throw Error('timeout');
      const pid = fault === 'pid' ? 1 : ++id;
      return Array.from({ length: n }, () => ({
        pid,
        tools:
          fault === 'empty' ? [] : [{ name: 'a', inputSchema: fault === 'schema' ? { id } : {} }],
        listMs: 1,
      }));
    });
    assert.ok(r.errors > 0);
    assert.equal(r.deltaMs, null);
  }
});
