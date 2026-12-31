/** Engram JSON transport rehearsal. No store path or connection is accepted from the caller. */
import Database from 'better-sqlite3';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { runSync } from '../core/run-command.js';
import { readJsonOrThrow } from '../core/json-io.js';

export function engramExecutable() {
  const name = process.platform === 'win32' ? 'engram.exe' : 'engram';
  return (process.env.PATH ?? '')
    .split(delimiter)
    .filter(isAbsolute)
    .map((folder) => join(folder, name))
    .find((file) => existsSync(file));
}

export function labEnvironment(
  dir: string,
  inherited: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  // runSync merges with process.env. Explicit undefined removes inherited keys on spawn.
  const clean: NodeJS.ProcessEnv = Object.fromEntries(
    Object.keys(inherited).map((key) => [key, undefined]),
  );
  return {
    ...clean,
    SystemRoot: inherited.SystemRoot,
    WINDIR: inherited.WINDIR,
    HOME: dir,
    USERPROFILE: dir,
    APPDATA: dir,
    LOCALAPPDATA: dir,
    TMPDIR: dir,
    TEMP: dir,
    TMP: dir,
    XDG_CONFIG_HOME: dir,
    XDG_DATA_HOME: dir,
    ENGRAM_DATA_DIR: dir,
    ENGRAM_NO_UPDATE_CHECK: '1',
    ENGRAM_CLOUD_AUTOSYNC: '0',
    HTTP_PROXY: 'http://127.0.0.1:0',
    HTTPS_PROXY: 'http://127.0.0.1:0',
  };
}

function seed(db: Database.Database) {
  // Non-contiguous local keys make raw rowid comparisons fail. The fixture includes
  // identical text with distinct event identities, a tombstone and a superseded edge.
  db.exec(`
    INSERT INTO sessions(id, project, directory) VALUES ('s1','gv-lab','.'),('s2','gv-lab','.');
    INSERT INTO observations(id,sync_id,session_id,type,title,content,project) VALUES
      (17,'a','s1','decision','Same','first','gv-lab'),
      (33,'b','s1','decision','Same','second','gv-lab'),
      (39,'c','s2','decision','Same','first','gv-lab'),
      (40,'d','s1','decision','Same','second','gv-lab'),
      (42,'e','s1','decision','Archived','removed','gv-lab');
    UPDATE sessions SET started_at='2026-01-01 10:00:00';
    UPDATE observations SET created_at='2026-01-01 10:01:00',updated_at='2026-01-01 10:01:00';
    UPDATE observations SET deleted_at='2026-01-01 10:02:00' WHERE id=42;
    INSERT INTO user_prompts(id,sync_id,session_id,content,project)
      VALUES (6,'p','s1','Compare A and B','gv-lab');
    UPDATE user_prompts SET created_at='2026-01-01 10:00:15';
    INSERT INTO memory_relations(id,sync_id,source_id,target_id,session_id,reason) VALUES
      (13,'r1','a','b','s1','earlier'), (21,'r2','b','c','s2','later');
    UPDATE memory_relations SET created_at='2026-01-01 10:01:30',updated_at='2026-01-01 10:03:00';
    UPDATE memory_relations SET superseded_at='2026-01-01 10:03:00',superseded_by_relation_id=21 WHERE id=13;
  `);
}

type Graph = Record<'sessions' | 'observations' | 'prompts' | 'relations', unknown[]>;
const fingerprint = (value: Graph) =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex');
export function compareTransfers(source: Graph, first: Graph, replay: Graph) {
  if (!isDeepStrictEqual(source, first)) throw Error('Engram first import changed the graph');
  if (!isDeepStrictEqual(first, replay)) throw Error('Engram replay changed the graph');
  const count = (graph: Graph) =>
    Object.values(graph).reduce((total, rows) => total + rows.length, 0);
  return {
    source: fingerprint(source),
    first: fingerprint(first),
    replay: fingerprint(replay),
    addedOnReplay: count(replay) - count(first),
  };
}

function inventory(dir: string, initialize = false) {
  const db = new Database(join(dir, 'engram.db'), { fileMustExist: true, readonly: !initialize });
  try {
    if (initialize) seed(db);
    const query = (sql: string) => db.prepare(sql).all();
    const graph = {
      sessions: query(
        'SELECT id,project,directory,started_at,ended_at,summary FROM sessions ORDER BY id',
      ),
      observations:
        query(`SELECT sync_id,session_id,type,title,content,project,scope,revision_count,duplicate_count,
        created_at,updated_at,deleted_at FROM observations ORDER BY sync_id`),
      prompts: query(
        'SELECT sync_id,session_id,content,project,created_at FROM user_prompts ORDER BY sync_id',
      ),
      relations:
        query(`SELECT r.sync_id,r.source_id,r.target_id,r.relation,r.judgment_status,r.reason,r.session_id,
        r.superseded_at,next.sync_id AS successor,r.created_at,r.updated_at FROM memory_relations r
        LEFT JOIN memory_relations next ON next.id=r.superseded_by_relation_id ORDER BY r.sync_id`),
    };
    const brokenReferences =
      query('PRAGMA foreign_key_check').length +
      query(`SELECT r.sync_id FROM memory_relations r
      LEFT JOIN observations a ON a.sync_id=r.source_id LEFT JOIN observations b ON b.sync_id=r.target_id
      LEFT JOIN sessions s ON s.id=r.session_id WHERE a.sync_id IS NULL OR b.sync_id IS NULL OR s.id IS NULL`)
        .length;
    if (brokenReferences) throw Error('Unresolved Engram reference');
    const ids = query(`SELECT 'obs' AS kind,sync_id,id FROM observations
      UNION ALL SELECT 'prompt',sync_id,id FROM user_prompts
      UNION ALL SELECT 'edge',sync_id,id FROM memory_relations ORDER BY kind,sync_id`);
    return {
      graph,
      ids,
      brokenReferences,
      deleted: query('SELECT id FROM observations WHERE deleted_at IS NOT NULL').length,
      superseded: query(
        'SELECT id FROM memory_relations WHERE superseded_by_relation_id IS NOT NULL',
      ).length,
      normalized: query('SELECT id FROM observations WHERE normalized_hash IS NOT NULL').length,
    };
  } finally {
    db.close();
  }
}

export function runNativeLab() {
  const exe = engramExecutable();
  if (!exe) throw Error('Engram CLI unavailable');
  const root = mkdtempSync(join(tmpdir(), 'gv-engram-native-'));
  try {
    const src = join(root, 'source'),
      dst = join(root, 'destination'),
      file = join(root, 'transfer.json');
    const cli = (cwd: string, ...args: string[]) => {
      const result = runSync(exe, args, { cwd, env: labEnvironment(cwd), timeout: 15000 });
      if (result.status !== 0)
        throw Error(
          'Engram ' + args[0] + ' failed: ' + (result.error?.message ?? result.stderr.slice(-300)),
        );
      return result.stdout.trim();
    };
    for (const cwd of [src, dst]) {
      mkdirSync(cwd);
      const empty = join(cwd, 'empty.json');
      cli(cwd, 'export', empty, '--all');
      if (Object.values(inventory(cwd).graph).some((rows) => rows.length))
        throw Error('Expected a fresh Engram instance');
    }
    const version = cli(src, 'version');
    const before = inventory(src, true);
    cli(src, 'export', file, '--project', 'gv-lab');
    if (!isDeepStrictEqual(before.graph, inventory(src).graph))
      throw Error('Engram export changed the source');
    const bytes = readFileSync(file);
    const transfer = readJsonOrThrow<{ version: string }>(file);
    const importOnce = () => {
      cli(dst, 'import', file);
      if (!readFileSync(file).equals(bytes)) throw Error('Engram changed the export');
      return inventory(dst);
    };
    const first = importOnce(),
      replay = importOnce();
    const comparison = compareTransfers(before.graph, first.graph, replay.graph);
    if (!isDeepStrictEqual(first.ids, replay.ids))
      throw Error('Engram replay changed local identities');
    return {
      status: 'PASS',
      version,
      exportVersion: transfer.version,
      ...comparison,
      counts: Object.fromEntries(
        Object.entries(replay.graph).map(([key, rows]) => [key, rows.length]),
      ),
      remappedLocalIds: before.ids.filter((row, i) => !isDeepStrictEqual(row, first.ids[i])).length,
      regeneratedHashes: first.normalized - before.normalized,
      deleted: replay.deleted,
      superseded: replay.superseded,
      brokenReferences: replay.brokenReferences,
    };
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.length !== 2) throw Error('Synthetic lab accepts no arguments');
  console.log(JSON.stringify(runNativeLab()));
}
