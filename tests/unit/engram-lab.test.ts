import { test } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import {
  evaluateRetrieval,
  multilingual,
  projectSnapshot,
} from '../../src/knowledge/engram-lab.js';
import { gradeRetrieval } from '../../src/retrieval/retrieval-grader.js';

function fixture() {
  const db = new Database(':memory:');
  db.exec(`CREATE TABLE observations(sync_id,project,scope,session_id,type,title,content,deleted_at);
 INSERT INTO observations VALUES ('a','p','s','1','t','same','one',NULL),('b','p','s','1','t','same','two',NULL),('c','p','s','1','t','same','two',NULL),('d','p','s','2','t','same','two',NULL),('e','p','s','1','t','same','two','deleted');
 CREATE TABLE memory_relations(sync_id,source_id,target_id);
 INSERT INTO memory_relations VALUES ('r','a','e');
 CREATE TABLE sync_mutations(seq,target_key,entity,entity_key,op,payload);
 INSERT INTO sync_mutations VALUES (1,'target','obs','a','add','one'),(2,'target','obs','a','add','one');`);
  return db;
}
test('idempotent snapshot preserves tombstones and distinguishes repeated events from candidates', () => {
  const db = fixture();
  try {
    assert.deepEqual(projectSnapshot(db), {
      first: { events: 2, nodes: 5, edges: 1 },
      second: { events: 0, nodes: 0, edges: 0 },
      broken: 0,
      repeatedTitles: 1,
      duplicateCandidates: 1,
      retryCandidates: 1,
    });
  } finally {
    db.close();
  }
});
test('rejects dangling references and identity conflicts', () => {
  for (const stmt of [
    "DELETE FROM observations WHERE sync_id='e'",
    'UPDATE sync_mutations SET seq=1',
  ]) {
    const db = fixture();
    try {
      db.exec(stmt);
      assert.throws(() => projectSnapshot(db), /Unresolved reference|Identity conflict/);
    } finally {
      db.close();
    }
  }
});
test('retrieval detects a partial result graded as perfect and distinguishes missing evidence', () => {
  const known = evaluateRetrieval(undefined, (q, chunks) => {
    const result = gradeRetrieval(q, chunks);
    for (const c of result.chunks)
      c.relevant = c.text === q || (chunks.length === 1 && c.text === 'respaldo');
    return result;
  });
  assert.deepEqual(known, {
    status: 'REGRESSION',
    tp: 2,
    fp: 1,
    fn: 0,
    tn: 3,
    precision: 2 / 3,
    recall: 1,
  });
  assert.equal(evaluateRetrieval([]).status, 'INCONCLUSIVE');
  assert.equal(evaluateRetrieval([{ chunks: [], expected: [] }]).precision, null);
  assert.throws(() => evaluateRetrieval([{ chunks: ['x'], expected: [] }]), /Incomplete/);
  const actual = evaluateRetrieval();
  assert.equal(actual.tp, 2);
  assert.equal(actual.status, 'PASS');
  assert.deepEqual(evaluateRetrieval(multilingual), {
    status: 'PASS',
    tp: 12,
    fp: 0,
    tn: 24,
    fn: 0,
    precision: 1,
    recall: 1,
  });
});
