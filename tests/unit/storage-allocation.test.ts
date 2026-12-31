import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import {
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { loadPolicy } from '../../src/ops/runtime-retention.js';
import { measureAllocation } from '../../src/ops/storage-allocation.js';

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'gv-d7-alloc-'));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
  const cache = join(root, '.runtime/mcp-cache');
  const snapshots = join(root, '.session/snapshots');
  const checkpoints = join(root, '.session/checkpoints');
  for (const dir of [cache, snapshots, checkpoints]) mkdirSync(dir, { recursive: true });
  const put = (file: string, size = 8193) => {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, Buffer.alloc(size));
    utimesSync(file, 100, 100);
    return lstatSync(file, { bigint: true }).blocks * 512n;
  };
  return { root, cache, snapshots, checkpoints, put, policy: loadPolicy() };
}
const key = 'server__tool__abcdef0123456789.json';

test('counts a single file once across all scopes and reports unseen names', async (t) => {
  const { root, cache, snapshots, checkpoints, put, policy } = fixture(t);
  const f = join(cache, key);
  const bytes = put(f);
  assert.ok(bytes > 0n);
  linkSync(f, join(snapshots, 'alias'));
  linkSync(f, join(checkpoints, 'alias'));
  linkSync(f, join(root, 'external'));
  const { totals, partial } = await measureAllocation(root, policy);
  assert.equal(partial, false);
  assert.equal(totals.cache.allocatedBytes, bytes);
  assert.equal(totals.cache.sharedBytes, bytes);
  assert.equal(totals.cache.externalLinks, 1n);
  assert.equal(totals.cache.expiredFiles, 0);
  for (const group of [totals.snapshots, totals.checkpoints]) {
    assert.equal(group.allocatedBytes, 0n);
    assert.equal(group.repeatedNames, 1);
    assert.equal(group.logicalBytes, 8193n);
  }
});

test('MCP simulation requires a direct expired key and explicit retention', async (t) => {
  const { root, cache, policy, put } = fixture(t);
  const allocated = put(join(cache, key));
  put(join(cache, 'nested', key));
  put(join(cache, 'other.json'));
  const fresh = join(cache, 'x__y__0123456789abcdef.json');
  put(fresh);
  utimesSync(fresh, new Date(), new Date());
  const before = readdirSync(root, { recursive: true });
  const out = await measureAllocation(root, policy);
  assert.equal(out.totals.cache.expiredFiles, 1);
  assert.equal(out.totals.cache.expiredLogicalBytes, 8193n);
  assert.equal(out.totals.cache.expiredAllocatedBytes, allocated);
  const rule = policy.prune.find((p) => p.path === 'mcp-cache')!;
  rule.keepNewest = 1;
  assert.equal((await measureAllocation(root, policy)).cacheSimulation, false);
  rule.keepNewest = 0;
  policy.preserve.push({ path: 'mcp-*', note: 'hold' });
  assert.equal((await measureAllocation(root, policy)).totals.cache.expiredFiles, 0);
  assert.deepEqual(readdirSync(root, { recursive: true }), before);
});

test('quarantine and junctions are skipped and no private names appear', async (t) => {
  const { root, checkpoints, put, policy } = fixture(t);
  put(join(root, 'external', 'private-marker'));
  put(join(checkpoints, 'artex-report', 'dummy'));
  symlinkSync(join(root, 'external'), join(checkpoints, 'via-link'), 'junction');
  const out = await measureAllocation(root, policy);
  assert.equal(out.skipped.links, 1);
  assert.equal(out.skipped.quarantine, 1);
  assert.equal(out.totals.checkpoints.names, 0);
  symlinkSync(join(root, 'external'), join(root, 'alias'), 'junction');
  const blocked = await measureAllocation(join(root, 'alias'), policy);
  assert.equal(blocked.partial, true);
  assert.equal(blocked.skipped.links, 3);
  assert.equal(blocked.entries, 0);
  assert.ok(
    !JSON.stringify(out, (_, v) => (typeof v === 'bigint' ? String(v) : v)).includes(
      'private-marker',
    ),
  );
});

test('entry budget and absent scopes produce partial totals', async (t) => {
  const { root, cache, put, policy } = fixture(t);
  put(join(cache, 'one'));
  put(join(cache, 'two'));
  const out = await measureAllocation(root, policy, 1);
  assert.equal(out.partial, true);
  assert.equal(out.entries, 1);
  assert.ok(out.skipped.limit);
  const empty = await measureAllocation(join(root, 'missing'), policy);
  assert.equal(empty.partial, true);
  assert.equal(empty.skipped.absent.length, 3);
  await assert.rejects(measureAllocation(root, policy, NaN), /Invalid budget/);
});
