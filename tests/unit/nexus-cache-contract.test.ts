import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import Database from 'better-sqlite3';

for (const root of ['src/database/nexus', 'apps/web-dashboard/server/database']) {
  async function fixture(t: TestContext) {
    const base = '../../' + root;
    const { MigrationRunner } = await import(base + '/repositories/MigrationRunner.ts');
    const { CacheRepo } = await import(base + '/repositories/CacheRepo.ts');
    const { DatabaseManager } = await import(base + '/manager.ts');
    const db = new Database(':memory:');
    t.after(() => db.close());
    new MigrationRunner(db).runMigrations();
    const cache = new CacheRepo(db);
    return { db, cache, manager: DatabaseManager.prototype };
  }

  test(
    root + ' rejects expired UTC entries on all read paths and prunes only expired rows',
    async (t) => {
      const { db, cache } = await fixture(t);
      const times = {
        today: "strftime('%Y-%m-%dT00:00:00.000Z', 'now')",
        past: "datetime('now', '-1 day')",
        now: "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')",
        future: "datetime('now', '+1 day')",
        permanent: 'NULL',
      };
      for (const [key, expression] of Object.entries(times)) {
        cache.saveSemanticCache(
          { key, response: key, inputText: key, inputEmbedding: { x: 1 } },
          'alpha',
        );
        db.prepare('UPDATE response_cache SET expires_at = ' + expression + ' WHERE key = ?').run(
          key,
        );
      }
      cache.setCachedResponse('beta', 'today', 'other');
      for (const key of ['today', 'past', 'now']) {
        assert.equal(cache.getCachedResponse('alpha', key), null, key);
        assert.equal(cache.findExactCache(key, 'alpha'), null, key);
      }
      assert.deepEqual(
        cache
          .getAllCacheEntries('alpha')
          .map((row: { key: string }) => row.key)
          .sort(),
        ['future', 'permanent'],
      );
      assert.equal(cache.getCacheStats('alpha').totalHits, 0);
      assert.equal(cache.getCacheStats('alpha').expired, 3);
      assert.equal(cache.getCacheStats('beta').expired, 0);
      assert.equal(cache.pruneExpiredCache(), 3);
      assert.equal(cache.pruneExpiredCache(), 0);
      assert.equal(cache.getCachedResponse('beta', 'today')?.response, 'other');
      assert.equal(cache.getCachedResponse('alpha', 'future')?.response, 'future');
      assert.equal(cache.findExactCache('permanent', 'alpha')?.response, 'permanent');
    },
  );

  test(root + ' treats equality as expired and preserves the next millisecond', async (t) => {
    const { db, cache } = await fixture(t);
    // Freeze just 'now', keeping SQLite's own timestamp parser for every comparison.
    const clock = new Database(':memory:');
    t.after(() => clock.close());
    const convert = clock.prepare('SELECT julianday(?)').pluck();
    const instant = '2026-12-28T13:00:00.100Z';
    db.function(
      'julianday',
      (value: unknown) => convert.get(value === 'now' ? instant : value) as number | null,
    );
    for (const [key, expiry] of [
      ['equal', instant],
      ['later', '2026-12-28T13:00:00.101Z'],
    ]) {
      cache.setCachedResponse('alpha', key, key);
      db.prepare('UPDATE response_cache SET expires_at = ? WHERE key = ?').run(expiry, key);
    }
    assert.equal(cache.getCachedResponse('alpha', 'equal'), null);
    assert.equal(cache.getCacheStats('alpha').expired, 1);
    assert.equal(cache.pruneExpiredCache(), 1);
    assert.equal(cache.getCachedResponse('alpha', 'later')?.response, 'later');
  });

  test(root + ' manager deletes the requested key for one tenant only', async (t) => {
    const { cache, manager } = await fixture(t);
    cache.setCachedResponse('alpha', 'shared', 'first');
    cache.setCachedResponse('beta', 'shared', 'second');
    cache.setCachedResponse('shared', 'alpha', 'preserve');
    manager.deleteCachedResponse.call({ cache }, 'shared', 'alpha');
    assert.equal(cache.getCachedResponse('alpha', 'shared'), null);
    assert.equal(cache.getCachedResponse('beta', 'shared')?.response, 'second');
    assert.equal(cache.getCachedResponse('shared', 'alpha')?.response, 'preserve');
  });
}
