import Database from 'better-sqlite3';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { estimateTokens } from '../compression/structural-compression.js';
import { opencodeDbPath } from '../tokens/token-ingest/readers.js';
import { modelSessionScope } from './model-session-state.js';

type Scope = ReturnType<typeof modelSessionScope>;
type Sample = {
  chat: string;
  model: string;
  input: number;
  output: number;
  error: string | null;
};

const safe = (value: number) => Number.isSafeInteger(value) && value > 0;
function p90(values: number[]) {
  return values.sort((a, b) => a - b)[Math.ceil(values.length * 0.9) - 1] ?? 0;
}

// Rows are newest first. Never sum a conversation's cumulative usage.
export function learnBudget(rows: Sample[], scope: Scope, instructions: number, prompt: number) {
  const outcomes = new Map<string, Map<string, boolean>>();
  const history: Sample[] = [];
  const starts = new Map<string, number>();
  for (const row of rows) {
    const failed = ['APIError', 'ProviderAuthError'].includes(row.error ?? '');
    const usable =
      !row.error && safe(row.input) && safe(row.output) && safe(row.input + row.output);
    if (typeof row.chat !== 'string' || !row.chat || (!usable && !failed)) continue;
    if (scope.kind === 'opencode' && row.model) {
      const sessions = outcomes.get(row.model) ?? new Map<string, boolean>();
      // One vote per model and chat. A later recovery replaces an earlier failure.
      if (!sessions.has(row.chat)) sessions.set(row.chat, failed);
      outcomes.set(row.model, sessions);
    }
    if (!usable) continue;
    const id =
      'prehashed' in scope && scope.prehashed
        ? createHash('sha256')
            .update(scope.kind + ':' + row.chat)
            .digest('hex')
        : row.chat;
    if (id === scope.id) history.push(row);
    else if (scope.kind === 'opencode') starts.set(row.chat, row.input);
  }
  const reliability = Array.from(outcomes, ([model, votes]) => {
    const failures = [...votes.values()].filter(Boolean).length;
    const sessions = votes.size;
    return {
      model,
      sessions,
      failures,
      penalty: sessions >= 5 && failures >= 2 ? failures / sessions : 0,
    };
  });
  const recent = history.slice(0, 32);
  const last = recent[0];
  const growth = recent
    .slice(1)
    .map((older, i) => Math.max(0, recent[i].input - older.input - older.output));
  const initial = starts.size >= 5 ? p90([...starts.values()]) : 0;
  const base = Math.max(instructions, last ? last.input + last.output : initial);
  const extra = growth.length >= 4 ? p90(growth) : 0;
  // The observed growth includes prompts. Avoid counting the same prompt twice.
  return {
    source: last ? 'conversation' : initial ? 'workspace' : base || prompt ? 'estimate' : 'none',
    turns: recent.length,
    workspaceSessions: starts.size,
    base,
    growth: extra,
    prompt,
    inputTokens: base + Math.max(extra, prompt),
    outputTokens: base || prompt ? Math.max(8192, p90(recent.map((r) => r.output))) : 0,
    reliability,
  };
}

function readSamples(root: string, scope: Scope, path: string) {
  const db = new Database(path, { readonly: true, fileMustExist: true, timeout: 100 });
  try {
    if (scope.kind === 'codex') {
      // Nexus stores local wall time. Codex input already includes cache reads.
      return db
        .prepare(
          `SELECT session_id chat, model, input_tokens input, output_tokens output, NULL error
        FROM token_transactions WHERE tenant_id=? AND session_id=? AND message_id LIKE 'codex:%'
        AND created_at BETWEEN datetime('now','localtime','-30 days') AND datetime('now','localtime')
        ORDER BY created_at DESC, rowid DESC LIMIT 64`,
        )
        .all(process.env.GENTLE_TENANT_ID || 'gentle-vanguard', scope.id) as Sample[];
    }
    // OpenCode reports cache outside input. Never select message text or error bodies.
    const now = Date.now();
    return db
      .prepare(
        `SELECT m.session_id chat,
      json_extract(m.data,'$.providerID') || '/' || json_extract(m.data,'$.modelID') model,
      json_extract(m.data,'$.tokens.input') + coalesce(json_extract(m.data,'$.tokens.cache.read'),0)
        + coalesce(json_extract(m.data,'$.tokens.cache.write'),0) input,
      json_extract(m.data,'$.tokens.output') output, json_extract(m.data,'$.error.name') error
      FROM session s JOIN message m ON m.session_id=s.id
      WHERE lower(replace(s.directory,char(92),'/'))=? AND m.time_created BETWEEN ? AND ?
        AND json_extract(m.data,'$.role')='assistant'
      ORDER BY m.time_created DESC,m.id DESC LIMIT 2048`,
      )
      .all(resolve(root).replaceAll('\\', '/').toLowerCase(), now - 30 * 86400000, now) as Sample[];
  } finally {
    db.close();
  }
}

export function automaticBudget(
  root: string,
  prompt = '',
  scope = modelSessionScope({ ...process.env }),
  database = scope.kind === 'codex'
    ? join(root, '.runtime', 'gentle-vanguard.db')
    : scope.kind === 'opencode'
      ? opencodeDbPath()
      : null,
) {
  let instructions = 0;
  let rows: Sample[] = [];
  let degraded = false;
  try {
    const file = join(root, 'AGENTS.md');
    if (existsSync(file)) instructions = estimateTokens(readFileSync(file, 'utf8'));
    if (database && existsSync(database)) rows = readSamples(root, scope, database);
  } catch {
    // An unreadable or incompatible local store must not prevent startup.
    degraded = true;
  }
  return { ...learnBudget(rows, scope, instructions, estimateTokens(prompt)), degraded };
}
