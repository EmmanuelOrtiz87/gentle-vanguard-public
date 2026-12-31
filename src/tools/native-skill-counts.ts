import { DatabaseSync } from 'node:sqlite';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

// Keep the interfaces separate: a registered skill, a referenced file and a call
// are different events. Only numeric aggregates leave SQLite.
const sources = {
  minimax: {
    file: '.minimax/v2/sqlite/runtime-state.sqlite',
    sql: `SELECT count(*) AS catalog,
      count(*) FILTER (WHERE use_count > 0) AS used,
      count(*) FILTER (WHERE use_count > 0 AND last_used_at_ms BETWEEN $since AND $now) AS active7d,
      coalesce(sum(use_count) FILTER (WHERE use_count > 0 AND first_seen_at_ms BETWEEN $since AND last_used_at_ms AND last_used_at_ms <= $now),0) AS minimumUses7d
      FROM local_runtime_skill_usage`,
  },
  opencode: {
    file: '.local/share/opencode/opencode.db',
    sql: `SELECT count(*) AS completed7d,
      count(distinct json_extract(data,'$.state.input.name')) AS distinctSkills7d
      FROM part WHERE time_created BETWEEN $since AND $now
      AND json_extract(data,'$.type')='tool' AND json_extract(data,'$.tool')='skill'
      AND json_extract(data,'$.state.status')='completed'`,
  },
  codex: {
    file: '.codex/thread_history_1.sqlite',
    sql: `SELECT count(*) FILTER (WHERE json_extract(a.value,'$.type')='read') AS classifiedReads7d,
      count(*) FILTER (WHERE json_extract(a.value,'$.type')='unknown') AS unclassifiedActions7d,
      count(*) FILTER (WHERE json_extract(a.value,'$.type')='read' AND
        (lower(json_extract(a.value,'$.name'))='skill.md' OR
         lower(replace(json_extract(a.value,'$.path'),char(92),'/')) LIKE '%/skill.md')) AS classifiedSkillReads7d
      FROM thread_items t,json_each(t.item_json,'$.commandActions') a
      WHERE t.item_type='commandExecution' AND t.created_at_ms BETWEEN $since AND $now
      AND json_extract(t.item_json,'$.exitCode')=0`,
  },
  copilot: {
    file: '.copilot/session-store.db',
    sql: `SELECT count(*) AS references7d,
      count(*) FILTER (WHERE lower(tool_name) IN ('read','view','read_file','readfile','get_file_contents')) AS readReferences7d
      FROM session_files WHERE julianday(first_seen_at) BETWEEN julianday($since/1000.0,'unixepoch') AND julianday($now/1000.0,'unixepoch')
      AND lower(replace(file_path,char(92),'/')) LIKE '%/skill.md'`,
  },
} as const;

export function nativeSkillCounts(home: string, now = Date.now()) {
  const since = now - 7 * 86400000;
  const counts = Object.entries(sources).map(([host, { file, sql }]) => {
    const path = join(home, file);
    if (!existsSync(path)) return { host, status: 'missing' };
    try {
      const db = new DatabaseSync(path, { readOnly: true });
      try {
        db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF');
        const values = db.prepare(sql).get({ $since: since, $now: now });
        if (
          !values ||
          !Object.values(values).every(
            (n) => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0,
          )
        )
          throw Error('invalid count');
        return { host, status: 'partial', values };
      } finally {
        db.close();
      }
    } catch {
      return { host, status: 'unreadable-or-incompatible' };
    }
  });
  return {
    since,
    now,
    counts: [...counts, { host: 'antigravity', status: 'unmapped-step-types' }],
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const report = nativeSkillCounts(homedir());
  console.log(JSON.stringify(report, null, 2));
  if (report.counts.some((r) => r.status === 'unreadable-or-incompatible')) process.exitCode = 1;
}
