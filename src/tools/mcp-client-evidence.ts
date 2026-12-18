import Database from 'better-sqlite3';
import { createReadStream, existsSync, readdirSync, lstatSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { join } from 'node:path';

function evidence(sample: boolean, observed: Set<string>, incomplete = false) {
  return {
    status: observed.size
      ? 'invocation-observed'
      : incomplete
        ? 'unreadable'
        : sample
          ? 'no-attributable-call'
          : 'no-data',
    observed: [...observed].sort(),
    incomplete,
  };
}

// Read invocation names only. OpenCode flattens server and tool names with an underscore.
export function openCodeEvidence(
  path: string | null,
  operations: string[],
  start: number,
  end: number,
) {
  const observed = new Set<string>();
  if (!path) return evidence(false, observed);
  try {
    const db = new Database(path, { readonly: true, fileMustExist: true });
    try {
      const names = new Map<string, string | null>();
      for (const key of new Set(operations)) {
        const alias = key.slice(5).replace('__', '_');
        names.set(alias, names.has(alias) ? null : key);
      }
      const rows = db
        .prepare(
          `
        SELECT DISTINCT json_extract(data, '$.tool') AS name FROM part
        WHERE time_created >= ? AND time_created < ?
        AND json_extract(data, '$.type') = 'tool'
        AND json_extract(data, '$.state.status') IN ('running','completed','error')
      `,
        )
        .all(start, end) as { name: string }[];
      for (const { name } of rows) {
        const key = names.get(name);
        if (key) observed.add(key);
      }
      return evidence(rows.length > 0, observed);
    } finally {
      db.close();
    }
  } catch {
    return evidence(false, observed, true);
  }
}

// Only direct session event streams. Never descend into files/ (workspace copies).
export async function copilotEvidence(
  dir: string,
  operations: string[],
  start: number,
  end: number,
) {
  const allowed = new Set(operations);
  const observed = new Set<string>();
  let incomplete = false;
  let sample = false;
  if (!existsSync(dir)) return evidence(false, observed);
  try {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const path = join(dir, entry.name, 'events.jsonl');
      if (!existsSync(path)) continue;
      try {
        const stat = lstatSync(path);
        if (!stat.isFile() || stat.mtimeMs < start) continue;
        const lines = createInterface({ input: createReadStream(path), crlfDelay: Infinity });
        for await (const line of lines) {
          if (!line.trim()) continue;
          try {
            const event = JSON.parse(line);
            const at = Date.parse(event?.timestamp);
            if (!(at >= start && at < end) || event.type !== 'tool.execution_start') continue;
            sample = true;
            const { mcpConfigServerName, mcpServerName, mcpToolName } = event.data ?? {};
            const server = mcpConfigServerName ?? mcpServerName;
            if (typeof server !== 'string' || typeof mcpToolName !== 'string') continue;
            const key = 'mcp__' + server + '__' + mcpToolName;
            if (allowed.has(key)) observed.add(key);
          } catch {
            incomplete = true;
          }
        }
      } catch {
        incomplete = true;
      }
    }
  } catch {
    incomplete = true;
  }
  return evidence(sample, observed, incomplete);
}
