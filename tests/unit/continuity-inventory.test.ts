import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { rotationInventory } from '../../src/ops/continuity-inventory.js';

test('metadata distinguishes incomplete rotation from latest point health without opening SQLite', (t) => {
  const base = mkdtempSync(join(tmpdir(), 'gv-layout-'));
  t.after(() => rmSync(base, { recursive: true, force: true, maxRetries: 3 }));
  const dir = join(base, 'engram');
  mkdirSync(dir);
  const now = Date.UTC(2026, 11, 29, 12);
  const report = () => rotationInventory(base, 'engram', 'fixture', now);
  assert.equal(report().status, 'EMPTY');
  for (let n = 2; n >= 0; n--) {
    const id = String(now - n);
    const path = join(dir, id);
    mkdirSync(path);
    writeFileSync(
      join(path, 'receipt.json'),
      JSON.stringify({
        store: 'engram',
        schema: 'gv-continuity-v1',
        source: 'fixture',
        id,
        verified: true,
        rows: 1,
        sha256: 'a'.repeat(64),
      }),
    );
    writeFileSync(join(path, 'copy.db'), 'intentionally not SQLite');
    assert.equal(report().status, n ? 'EXPECTED' : 'OVERDUE');
  }
  const previous = join(dir, String(now - 1));
  writeFileSync(join(previous, 'copy.db-shm'), '');
  const before = readdirSync(dir, { recursive: true });
  assert.deepEqual(report(), {
    store: 'engram',
    status: 'REVIEW',
    points: 3,
    latest: String(now),
    due: 1,
    pending: 0,
    issues: [{ id: String(now - 1), reason: 'sqlite-sidecars' }],
  });
  assert.deepEqual(readdirSync(dir, { recursive: true }), before);
  mkdirSync(join(dir, '.pending-test'));
  assert.equal(report().status, 'RECHECK');
});
