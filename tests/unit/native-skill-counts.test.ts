import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { nativeSkillCounts } from '../../src/tools/native-skill-counts.js';
test('native reports separate observed reads, references, and missing coverage', (t) => {
  const home = mkdtempSync(join(tmpdir(), 'gv-counts-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const now = Date.parse('2026-12-30T00:00:00Z');
  const seed = (file: string, sql: string) => {
    const path = join(home, file);
    mkdirSync(dirname(path), { recursive: true });
    const db = new DatabaseSync(path);
    try {
      db.exec(sql);
    } finally {
      db.close();
    }
  };
  assert.equal(nativeSkillCounts(home, now).counts.filter((x) => x.status === 'missing').length, 4);
  seed(
    '.minimax/v2/sqlite/runtime-state.sqlite',
    `CREATE TABLE local_runtime_skill_usage(use_count,last_used_at_ms,first_seen_at_ms);
 INSERT INTO local_runtime_skill_usage VALUES (3,${now},${now - 1}),(28,${now},0),(4,${now + 1},${now}),(0,${now},${now});`,
  );
  seed(
    '.copilot/session-store.db',
    `CREATE TABLE session_files(file_path,tool_name,first_seen_at);
 INSERT INTO session_files VALUES ('private/SKILL.md','apply_patch','2026-12-29'),('private/SKILL.md','view','2026-12-28'),('private/SKILL.md','view','2025-01-01');`,
  );
  seed(
    '.local/share/opencode/opencode.db',
    `CREATE TABLE part(time_created,data);
 INSERT INTO part VALUES (${now},'{"type":"tool","tool":"skill","state":{"status":"completed","input":{"name":"private"}}}'),(${now},'{"type":"tool","tool":"skill","state":{"status":"error"}}');`,
  );
  seed(
    '.codex/thread_history_1.sqlite',
    `CREATE TABLE thread_items(item_type,created_at_ms,item_json);
 INSERT INTO thread_items VALUES ('commandExecution',${now},'{"exitCode":0,"commandActions":[{"type":"unknown"},{"type":"read","path":"private/SKILL.md"}]}'),('commandExecution',${now},'{"exitCode":1,"commandActions":[{"type":"read","name":"SKILL.md"}]}');`,
  );
  const result = nativeSkillCounts(home, now);
  const counts = JSON.parse(JSON.stringify(result.counts));
  assert.doesNotMatch(JSON.stringify(result), /private/);
  assert.deepEqual(counts[0].values, { catalog: 4, used: 3, active7d: 2, minimumUses7d: 3 });
  assert.deepEqual(counts[1].values, { completed7d: 1, distinctSkills7d: 1 });
  assert.deepEqual(counts[2].values, {
    classifiedReads7d: 1,
    unclassifiedActions7d: 1,
    classifiedSkillReads7d: 1,
  });
  assert.deepEqual(counts[3].values, { references7d: 2, readReferences7d: 1 });
  assert.equal(counts[4].status, 'unmapped-step-types');
  seed('.copilot/session-store.db', 'DROP TABLE session_files');
  assert.equal(nativeSkillCounts(home, now).counts[3].status, 'unreadable-or-incompatible');
});
