import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { describe, it } from 'node:test';
import { MigrationRunner } from '../../src/database/nexus/repositories/MigrationRunner.js';
import { SkillRepo } from '../../src/database/nexus/repositories/SkillRepo.js';
import { recommend } from '../../src/orchestration/recommend-agent.js';
import { e2eCounts, recordRoutingOutcome } from '../../src/orchestration/route-and-delegate.js';

it('keeps bounded E2E counters without local paths, raw logs or invented zeros', () => {
  const counts = { pass: 28, fail: 0, summaries: 2, runnerFailed: false };
  const result = {
    ...counts,
    executionKind: 'e2e-smoke',
    evidenceKind: 'e2e-smoke-log',
    logPath: 'local',
    output: 'private',
  };
  assert.deepEqual(e2eCounts(result), counts);
  assert.deepEqual(e2eCounts({ ...result, runnerFailed: true }), { ...counts, runnerFailed: true });
  for (const invalid of [
    { fail: undefined },
    { pass: -1 },
    { summaries: 1.5 },
    { runnerFailed: 'false' },
    { executionKind: 'other' },
  ])
    assert.equal(e2eCounts({ ...result, ...invalid }), undefined);
});

function createRoutingRepo(): { db: Database.Database; repo: SkillRepo } {
  const db = new Database(':memory:');
  new MigrationRunner(db).runMigrations();
  return { db, repo: new SkillRepo(db) };
}

describe('routing learning loop', () => {
  it('records a successful delegation and Nexus becomes the next recommendation authority', () => {
    const { db, repo } = createRoutingRepo();
    recordRoutingOutcome('testing', 'custom-test-agent', true, 'tenant-a', {
      recordRoutingOutcome: (pattern, target, success, tenantId) =>
        repo.recordRoutingOutcome(tenantId, pattern, target, success),
    });

    const rule = repo.getEnabledRoutingRules('tenant-a')[0];
    assert.equal(rule.hitCount, 1);
    assert.equal(rule.successCount, 1);
    assert.equal(rule.successRate, 100);

    assert.deepEqual(
      recommend('run testing checks', '', 3, {
        tenantId: 'tenant-a',
        nexus: repo,
        registeredAgents: new Set(['custom-test-agent']),
      }),
      {
        domain: 'testing',
        recommended: 'custom-test-agent',
        confidence: 1,
        alternatives: [],
        source: 'nexus',
      },
    );
    db.close();
  });

  it('keeps outcomes isolated by tenant and records failures', () => {
    const { db, repo } = createRoutingRepo();
    repo.recordRoutingOutcome('tenant-a', 'security', 'security-agent', false);
    repo.recordRoutingOutcome('tenant-b', 'security', 'other-security-agent', true);

    const failed = repo.getEnabledRoutingRules('tenant-a')[0];
    assert.equal(failed.hitCount, 1);
    assert.equal(failed.successCount, 0);
    assert.equal(failed.successRate, 0);
    assert.equal(repo.getEnabledRoutingRules('tenant-b')[0].target, 'other-security-agent');
    assert.equal(
      (
        recommend('security audit', '', 3, {
          tenantId: 'tenant-a',
          nexus: repo,
          registeredAgents: new Set(['security-agent', 'other-security-agent']),
        }) as {
          recommended: string;
        }
      ).recommended,
      'security-agent',
    );
    db.close();
  });
});
