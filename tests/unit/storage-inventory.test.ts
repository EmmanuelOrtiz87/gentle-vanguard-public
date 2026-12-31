import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import {
  linkSync,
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
import { runSync } from '../../src/core/run-command.js';
import { loadPolicy } from '../../src/ops/runtime-retention.js';
import { assetInventory, scanStorage } from '../../src/ops/storage-inventory.js';

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'gv-d7-'));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
  const put = (relative: string, bytes: number) => {
    const path = join(root, relative);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, Buffer.alloc(bytes));
    return path;
  };
  return { root, put, policy: loadPolicy() };
}
const age = (file: string) => utimesSync(file, 100, 100);
const key = 'mcp-cache/server__tool__0123456789abcdef.json';

test('only expired reproducible cache files contribute to the strict simulation', async (t) => {
  const { root, put, policy } = fixture(t);
  const file = put('.runtime/' + key, 15);
  put('.runtime/mcp-cache/private-marker.json', 21);
  put('.runtime/mcp-cache/a__b__1234567890abcdef.json', 14);
  put('.runtime/q8-26-connect/runtime.tar', 70);
  put('.runtime/q8-26-connect/other.tar', 30);
  put('.runtime/commerce/state', 51);
  put('.runtime/backups/archive', 24);
  put('.runtime/gv-deck-trial/output', 40);
  put('.runtime/q8-26-connect/config.env', 90);
  put('.backups/engram/point', 12);
  put('.session/checkpoints/point', 31);
  put('apps/vanguard-connect/backups/data', 10);
  put('GentleVanguard/continuity-v1/engram/point', 99);
  age(file);
  const before = readdirSync(root, { recursive: true });
  const out = await scanStorage(root, policy, root);
  assert.equal(out.expiredCacheBytes, 15);
  assert.equal(out.conditionalArchiveBytes, 70);
  assert.equal(out.scopes.runtime.bytes, 355);
  assert.equal(out.groups.commerce?.bytes, 51);
  assert.equal(out.groups.deck?.bytes, 40);
  assert.equal(out.groups.backups?.bytes, 36);
  assert.equal(out.groups.connect?.bytes, 10);
  assert.equal(out.groups.checkpoints?.bytes, 31);
  assert.equal(out.groups.continuity?.bytes, 99);
  assert.ok(!JSON.stringify(out).includes('private-marker'));
  assert.deepEqual(readdirSync(root, { recursive: true }), before);
  policy.prune.find((p) => p.path === 'mcp-cache')!.keepNewest = 1;
  assert.equal((await scanStorage(root, policy)).expiredCacheBytes, 0);
  policy.prune.find((p) => p.path === 'mcp-cache')!.keepNewest = 0;
  policy.preserve.push({ path: 'mcp-*', note: 'hold' });
  assert.equal((await scanStorage(root, policy)).expiredCacheBytes, 0);
});
test('skips junctions and quarantine, reports multiple names without claiming their bytes', async (t) => {
  const { root, put, policy } = fixture(t);
  const file = put('.runtime/' + key, 35);
  age(file);
  linkSync(file, join(root, '.runtime/mcp-cache/x__y__0123456789abcdef.json'));
  put('.runtime/artex-report/untouched', 32);
  put('external/untouched', 40);
  symlinkSync(join(root, 'external'), join(root, '.runtime/junction'), 'junction');
  symlinkSync(join(root, 'external'), join(root, '.backups'), 'junction');
  const out = await scanStorage(root, policy);
  assert.equal(out.skipped.links, 2);
  assert.equal(out.skipped.quarantine, 1);
  assert.equal(out.scopes.runtime.multiLinkBytes, 70);
  assert.equal(out.scopes.runtime.files, 2);
  assert.equal(out.expiredCacheBytes, 0);
});
test('reports a partial scan at the entry budget', async (t) => {
  const { root, put, policy } = fixture(t);
  put('.runtime/a', 4);
  put('.runtime/b', 4);
  const out = await scanStorage(root, policy, undefined, 1);
  assert.equal(out.entries, 1);
  assert.equal(out.skipped.limit, true);
  assert.equal(out.scopes.runtime.files, 1);
});
test('blob identity groups duplicates separately from physical free space', (t) => {
  const { root, put } = fixture(t);
  put('a/brand-kit.zip', 100);
  put('b/brand-kit.zip', 100);
  put('c/x.png', 11);
  put('c/y.png', 11);
  put('d/x.png', 12);
  put('d/other.txt', 12);
  for (const args of [
    ['init', '--quiet'],
    ['add', '--', '.'],
  ]) {
    const result = runSync('git', args, {
      cwd: root,
      env: { GIT_DIR: undefined, GIT_WORK_TREE: undefined, GIT_INDEX_FILE: undefined },
    });
    assert.equal(result.status, 0);
  }
  assert.deepEqual(assetInventory(root), {
    files: 5,
    bytes: 234,
    repeatedBytes: 111,
    repeatedGroups: 2,
    kits: 2,
    kitBytes: 200,
    repeatedKitBytes: 100,
  });
});
