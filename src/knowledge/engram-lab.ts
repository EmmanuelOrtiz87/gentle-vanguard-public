import Database from 'better-sqlite3';
import { copyFileSync, mkdtempSync, rmSync, rmdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { readJsonOrThrow } from '../core/json-io.js';
import { digest } from '../database/nexus/historical-backup.js';
import { gradeRetrieval } from '../retrieval/retrieval-grader.js';

// All identities belong to one snapshot. seq is not a global id across installations.
export function projectSnapshot(db: Database.Database) {
  const scalar = (sql: string) => db.prepare(sql).pluck().get() as number;
  db.exec(`PRAGMA temp_store=MEMORY;
 CREATE TEMP TABLE events(seq INTEGER PRIMARY KEY, target_key,entity,entity_key,op,payload);
 CREATE TEMP TABLE nodes(sync_id TEXT PRIMARY KEY NOT NULL);
 CREATE TEMP TABLE edges(sync_id TEXT PRIMARY KEY NOT NULL,source_id,target_id);`);
  const replay = () => {
    const events = db
      .prepare(
        'INSERT INTO events SELECT seq,target_key,entity,entity_key,op,payload FROM sync_mutations WHERE true ON CONFLICT(seq) DO NOTHING',
      )
      .run().changes;
    const nodes = db
      .prepare(
        'INSERT INTO nodes SELECT sync_id FROM observations WHERE true ON CONFLICT(sync_id) DO NOTHING',
      )
      .run().changes;
    const edges = db
      .prepare(
        'INSERT INTO edges SELECT sync_id,source_id,target_id FROM memory_relations WHERE true ON CONFLICT(sync_id) DO NOTHING',
      )
      .run().changes;
    return { events, nodes, edges };
  };
  const first = replay();
  const second = replay();
  if (!first.events || !first.nodes || !first.edges) throw Error('Insufficient snapshot evidence');
  if (
    first.events !== scalar('SELECT count(*) FROM sync_mutations') ||
    first.nodes !== scalar('SELECT count(*) FROM observations') ||
    first.edges !== scalar('SELECT count(*) FROM memory_relations') ||
    Object.values(second).some(Boolean)
  )
    throw Error('Identity conflict');
  const broken = scalar(
    'SELECT count(*) FROM edges e LEFT JOIN nodes a ON e.source_id=a.sync_id LEFT JOIN nodes b ON e.target_id=b.sync_id WHERE a.sync_id IS NULL OR b.sync_id IS NULL',
  );
  if (broken) throw Error('Unresolved reference');
  const repeatedTitles = scalar(
    'SELECT count(*) FROM (SELECT title FROM observations WHERE deleted_at IS NULL GROUP BY project,scope,title HAVING count(DISTINCT content)>1)',
  );
  const duplicateCandidates = scalar(
    'SELECT coalesce(sum(n-1),0) FROM (SELECT count(*) n FROM observations WHERE deleted_at IS NULL GROUP BY project,scope,session_id,type,title,content HAVING count(*)>1)',
  );
  const retryCandidates = scalar(
    'SELECT count(*) FROM (SELECT payload,lag(payload) OVER (PARTITION BY target_key,entity,entity_key,op ORDER BY seq) prior FROM events) WHERE payload=prior',
  );
  return { first, second, broken, repeatedTitles, duplicateCandidates, retryCandidates };
}

export async function runLab(folder: string) {
  const source = join(folder, 'engram.db');
  const { dbSha256 } = readJsonOrThrow<{ dbSha256: string }>(join(folder, 'manifest.json'));
  if (
    !/^[0-9a-f]{64}$/.test(dbSha256) ||
    statSync(source + '-wal', { throwIfNoEntry: false })?.size
  )
    throw Error('Expected a sealed backup');
  const dir = mkdtempSync(join(tmpdir(), 'gv-memory-'));
  const file = join(dir, 'snapshot.db');
  try {
    copyFileSync(source, file);
    if ((await digest(file)) !== dbSha256) throw Error('Backup digest mismatch');
    const db = new Database(file, { readonly: true, fileMustExist: true });
    try {
      return projectSnapshot(db);
    } finally {
      db.close();
    }
  } finally {
    for (const suffix of ['-shm', '-wal', '']) rmSync(file + suffix, { force: true });
    rmdirSync(dir);
  }
}
type Sample = { query?: string; chunks: string[]; expected: boolean[] };
const full = 'respaldo nexus sqlite',
  partial = 'respaldo',
  irrelevant = 'tomate café';
const corpus: Sample[] = [
  { chunks: [full], expected: [true] },
  { chunks: [partial], expected: [false] },
  { chunks: [irrelevant], expected: [false] },
  { chunks: [full, partial, irrelevant], expected: [true, false, false] },
];
export const multilingual: Sample[] = [
  ['recuperación datos sqlite', 'recuperación', 'La recuperación de datos usa SQLite.'],
  ['assinatura versão pacote', 'versão', 'Confira a assinatura do pacote e a versão.'],
  ['refresh token expiry', 'token', 'Refresh token expiry and renewal'],
  ['índice búsquedas locales', 'locales', 'El índice admite búsquedas locales'],
  ['sessão cópia segura', 'segura', 'Cópia segura da sessão'],
  ['verify backup checksum', 'backup', 'Verify the checksum of every backup'],
].flatMap(([query, part, answer]) => [
  { query, chunks: [part], expected: [false] },
  { query, chunks: [part + ' ' + part + ' ' + part], expected: [false] },
  { query, chunks: [answer, part, 'zebra'], expected: [true, false, false] },
  { query, chunks: [answer], expected: [true] },
]);
export function evaluateRetrieval(samples = corpus, grade: typeof gradeRetrieval = gradeRetrieval) {
  let tp = 0,
    fp = 0,
    fn = 0,
    tn = 0;
  for (const { query = full, chunks, expected } of samples) {
    if (chunks.length !== expected.length) throw Error('Incomplete labels');
    const results = grade(query, chunks).chunks;
    if (results.length !== chunks.length || results.some((r, i) => r.index !== i))
      throw Error('Missing or unordered grades');
    for (const { index, relevant } of results) {
      if (expected[index]) {
        if (relevant) tp++;
        else fn++;
      } else if (relevant) fp++;
      else tn++;
    }
  }
  return {
    status: (!tp && !fn) || (!tn && !fp) ? 'INCONCLUSIVE' : fp || fn ? 'REGRESSION' : 'PASS',
    tp,
    fp,
    fn,
    tn,
    precision: tp + fp ? tp / (tp + fp) : null,
    recall: tp + fn ? tp / (tp + fn) : null,
  };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const date = process.argv[2];
  if (!/^\d{8}$/.test(date ?? '')) throw Error('Expected YYYYMMDD');
  const snapshot = await runLab(join('.backups', 'engram', date));
  const retrieval = evaluateRetrieval();
  const extended = evaluateRetrieval(multilingual);
  console.log(JSON.stringify({ snapshot, retrieval, extended }));
  process.exitCode = [retrieval, extended].some((r) => r.status === 'INCONCLUSIVE')
    ? 2
    : [retrieval, extended].every((r) => r.status === 'PASS')
      ? 0
      : 1;
}
