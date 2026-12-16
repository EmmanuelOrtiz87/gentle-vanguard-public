import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { skillActivity } from '../../src/skills/skill-usage-tracker.js';

test('reports named activity separately, without treating reads as successes or mixing tenants', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'gv-activity-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, '.session', 'skill-usage');
  mkdirSync(dir, { recursive: true });
  const add = (name: string, n: number) =>
    writeFileSync(
      join(dir, name + '.json'),
      JSON.stringify({
        skillName: name,
        useCount: n,
        failureCount: 0,
        successRate: 1,
        lastUsedAt: null,
      }),
    );
  add('empty', 0);
  writeFileSync(join(dir, 'events.json'), '[{"domain":"other","task":"private"}]');
  writeFileSync(join(dir, 'corrupt.json'), '{');
  add('shared', 2);
  const file = join(root, '.runtime', 'gentle-vanguard.db');
  assert.equal(skillActivity(root).status, 'absent');
  assert.equal(existsSync(file), false);
  mkdirSync(join(root, '.runtime'));
  const db = new Database(file);
  try {
    db.exec(
      "CREATE TABLE skill_usage (tenant_id TEXT,skill_id TEXT,count INTEGER,last_used TEXT); INSERT INTO skill_usage VALUES ('gentle-vanguard','shared',2,'2026-01-01'),('gentle-vanguard','shared',1,'2026-01-03'),('other','shared',50,'2026-03-03'),('other','private',10,'2026-02-02'),('gentle-vanguard','named',8,'2026-01-04')",
    );
  } finally {
    db.close();
  }
  const report = skillActivity(root);
  assert.equal(report.status, 'available');
  assert.equal(report.histories, 1);
  assert.equal(report.invalid, 1);
  assert.deepEqual(
    report.rows.map((r) => [r.name, r.local, r.calls, r.last]),
    [
      ['named', null, 8, '2026-01-04'],
      ['shared', 2, 3, '2026-01-03'],
      ['empty', 0, 0, null],
    ],
  );
  assert.equal(JSON.stringify(report).includes('successRate'), false);
});
test('an incompatible database is not an empty history', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'gv-activity-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, '.runtime'));
  new Database(join(root, '.runtime', 'gentle-vanguard.db')).close();
  assert.equal(skillActivity(root).status, 'unavailable');
  assert.equal(existsSync(join(root, '.session')), false);
});
