import { test } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { probeEngramFts } from '../../src/knowledge/engram-rag-reindex.js';

test('Engram: absence, no data, missing FTS and partial external index are distinct', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'gv-fts-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'test.db');
  assert.equal(probeEngramFts(path).reason, 'missing-database');
  const db = new Database(path);
  t.after(() => {
    if (db.open) db.close();
  });
  db.exec(
    "CREATE TABLE observations(id INTEGER PRIMARY KEY, project TEXT,deleted_at TEXT); INSERT INTO observations VALUES(1,'other',null)",
  );
  assert.equal(probeEngramFts(path).reason, 'empty-project');
  db.exec(
    "INSERT INTO observations VALUES(2,'gentle-vanguard',null),(3,'gentle-vanguard','deleted'),(4,'gentle-vanguard',null)",
  );
  assert.equal(probeEngramFts(path).status, 'FAIL');
  db.exec(
    "CREATE VIRTUAL TABLE observations_fts USING fts5(project,content='observations',content_rowid='id',tokenize='trigram'); INSERT INTO observations_fts(rowid,project) SELECT id,project FROM observations WHERE id<4",
  );
  assert.equal(probeEngramFts(path).reason, 'incomplete-index');
  db.exec(
    'INSERT INTO observations_fts(rowid,project) SELECT id,project FROM observations WHERE id=4',
  );
  db.close();
  const before = readFileSync(path);
  assert.deepEqual(probeEngramFts(path), {
    status: 'PASS',
    reason: 'project-match',
    live: 2,
    indexed: 2,
  });
  assert.deepEqual(readFileSync(path), before);
});
