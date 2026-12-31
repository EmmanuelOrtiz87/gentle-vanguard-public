import assert from 'node:assert/strict';
import { CacheRepo as DashboardCache } from '../../apps/web-dashboard/server/database/repositories/CacheRepo.js';
import { test } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('Nexus restart preserves tenant boundaries and separates evaluation from production', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'gv-nexus-restart-'));
  const file = 'restart.db';
  const previous = {
    GENTLE_VANGUARD_DB_DIR: process.env.GENTLE_VANGUARD_DB_DIR,
    GENTLE_VANGUARD_DB_FILE: process.env.GENTLE_VANGUARD_DB_FILE,
  };
  t.after(() => {
    for (const [k, v] of Object.entries(previous)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    rmSync(root, { recursive: true, force: true });
  });
  process.env.GENTLE_VANGUARD_DB_DIR = root;
  process.env.GENTLE_VANGUARD_DB_FILE = file;
  const { DatabaseManager } = await import('../../src/database/nexus/manager.js');
  assert.equal(DatabaseManager.configuredPath, join(root, file));
  try {
    const db = DatabaseManager.getInstance();
    assert.equal(db.database.name, join(root, file));
    assert.equal(db.hasData(), false);
    for (const [tenant, n] of [
      ['alpha', 2],
      ['beta', 5],
    ] as const) {
      db.insertMetricSnapshot({ tokens_used: n }, tenant);
      db.insertEvent('restart-' + tenant, { n }, tenant);
      db.setCachedResponse('shared', tenant, 'fixture', 30, tenant);
      db.saveSemanticCache(
        {
          key: 'semantic',
          inputText: 'sample',
          inputEmbedding: { x: n },
          response: tenant,
          ttlMinutes: 30,
        },
        tenant,
      );
      db.recordTokenUsage('session', n, 1, 0, 'fixture', tenant);
      db.recordSkillUsage('search', 'session', n, 0, tenant);
      db.recordSkillOutcome('search', true, { evidenceKind: 'evaluation' }, tenant);
      db.recordSkillOutcome('search', false, { evidenceKind: 'production' }, tenant);
    }
    DatabaseManager.resetInstance();
    const restored = DatabaseManager.getInstance();
    assert.notEqual(restored, db);
    restored.runMigrations();
    const dashboard = new DashboardCache(restored.database);
    assert.equal(restored.database.pragma('integrity_check', { simple: true }), 'ok');
    assert.equal(restored.getCachedResponse('shared'), null);
    assert.deepEqual(restored.getSkillOutcomeSummary('all'), []);
    for (const [tenant, n] of [
      ['alpha', 2],
      ['beta', 5],
    ] as const) {
      assert.ok(restored.hasData(tenant));
      assert.equal(restored.getLatestMetricSnapshot(tenant)?.tokens_used, n);
      assert.equal(restored.getMetricHistory(2, undefined, tenant).length, 1);
      assert.deepEqual(
        restored.getRecentEvents(10, tenant).map((row) => row.type),
        ['restart-' + tenant],
      );
      assert.equal(restored.getCachedResponse('shared', tenant)?.response, tenant);
      assert.equal(restored.findExactCache('semantic', tenant)?.response, tenant);
      const expected = [
        { key: 'semantic', response: tenant, inputText: 'sample', inputEmbedding: { x: n } },
      ];
      assert.deepEqual(restored.getAllCacheEntries(tenant), expected);
      assert.deepEqual(dashboard.getAllCacheEntries(tenant), expected);
      assert.deepEqual(restored.getTokenUsageBySession('session', tenant), {
        totalPrompt: n,
        totalCompletion: 1,
        totalCost: 0,
      });
      assert.equal(restored.getTopSkills(2, tenant).length, 1);
      assert.equal(restored.getSkillOutcomeSummary(undefined, tenant)[0].successes, 0);
      assert.equal(restored.getSkillOutcomeSummary('evaluation', tenant)[0].successes, 1);
    }
    restored.deleteCachedResponse('shared', 'alpha');
    assert.equal(restored.getCachedResponse('shared', 'alpha'), null);
    assert.equal(restored.getCachedResponse('shared', 'beta')?.response, 'beta');
  } finally {
    DatabaseManager.resetInstance();
  }
});
