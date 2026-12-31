// Compatibility entry point. Engram maintains FTS5 via triggers.
import Database from 'better-sqlite3';
import { statSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { resolveEngramDbPath } from './engram-paths.js';

export function probeEngramFts(path = resolveEngramDbPath(), project = 'gentle-vanguard') {
  if (project.trim().length < 3 || project.includes('\0'))
    return { status: 'FAIL', reason: 'invalid-project' } as const;
  try {
    if (!statSync(path, { throwIfNoEntry: false }))
      return { status: 'WARN', reason: 'missing-database' } as const;
    const db = new Database(path, { readonly: true, fileMustExist: true, timeout: 2000 });
    try {
      return db.transaction(() => {
        const live = db
          .prepare('SELECT count(*) FROM observations WHERE project=? AND deleted_at IS NULL')
          .pluck()
          .get(project) as number;
        if (!live) return { status: 'WARN', reason: 'empty-project' } as const;
        // External content tables can return all rows without MATCH, even when the index is empty.
        const indexed = db
          .prepare(
            'SELECT count(*) FROM observations_fts JOIN observations o ON o.id=observations_fts.rowid WHERE observations_fts MATCH ? AND o.project=? AND o.deleted_at IS NULL',
          )
          .pluck()
          .get('project : "' + project.replaceAll('"', '""') + '"', project) as number;
        return indexed === live
          ? ({ status: 'PASS', reason: 'project-match', live, indexed } as const)
          : ({ status: 'FAIL', reason: 'incomplete-index', live, indexed } as const);
      })();
    } finally {
      db.close();
    }
  } catch {
    return { status: 'FAIL', reason: 'unreadable-database-or-index' } as const;
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const result =
    args.length === 0 || (args.length === 2 && args[0] === '--project')
      ? probeEngramFts(undefined, args[1])
      : { status: 'FAIL', reason: 'invalid-arguments' };
  console.log(JSON.stringify(result));
  process.exitCode = result.status === 'PASS' ? 0 : result.status === 'WARN' ? 2 : 1;
}
