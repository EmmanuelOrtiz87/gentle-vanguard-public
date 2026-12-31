import Database from 'better-sqlite3';
import { existsSync, readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { zstdDecompressSync } from 'node:zlib';

// Fuentes por herramienta (extensible). opencode es la principal (corre el stack).
export function opencodeDbPath(): string | null {
  const candidates = [
    join(process.env.USERPROFILE || '', '.local', 'share', 'opencode', 'opencode.db'),
    join(process.env.HOME || '', '.local', 'share', 'opencode', 'opencode.db'),
    join(process.env.LOCALAPPDATA || '', 'opencode', 'opencode.db'),
  ];
  for (const p of candidates) if (existsSync(p)) return p;
  return null;
}

export interface SessionUsage {
  sessionId: string;
  tokensInput: number;
  tokensOutput: number;
  tokensReasoning: number;
  tokensCacheRead: number;
  tokensCacheWrite: number;
  cost: number;
  model: string;
  provider: string;
  timeUpdated: number;
}

/** Lee las sesiones con uso real desde la DB de opencode (readonly). */
export function readOpencodeSessions(dbPath: string, sinceTimeUpdated = 0): SessionUsage[] {
  const db = new Database(dbPath, { readonly: true });
  try {
    const rows = db
      .prepare(
        `SELECT id, tokens_input, tokens_output, tokens_reasoning, tokens_cache_read,
                tokens_cache_write, cost, model, time_updated
         FROM session
         WHERE (tokens_input > 0 OR tokens_output > 0)
           AND time_updated >= ?
         ORDER BY time_updated ASC`,
      )
      .all(sinceTimeUpdated) as Array<{
      id: string;
      tokens_input: number | null;
      tokens_output: number | null;
      tokens_reasoning: number | null;
      tokens_cache_read: number | null;
      tokens_cache_write: number | null;
      cost: number | null;
      model: string | null;
      time_updated: number;
    }>;
    return rows.map((r) => {
      let model = r.model || '';
      let provider = '';
      try {
        const m = JSON.parse(r.model || '{}') as { id?: string; providerID?: string };
        model = m.id || model;
        provider = m.providerID || '';
      } catch {
        /* model is a plain string */
      }
      return {
        sessionId: r.id,
        tokensInput: r.tokens_input ?? 0,
        tokensOutput: r.tokens_output ?? 0,
        tokensReasoning: r.tokens_reasoning ?? 0,
        tokensCacheRead: r.tokens_cache_read ?? 0,
        tokensCacheWrite: r.tokens_cache_write ?? 0,
        cost: r.cost ?? 0,
        model,
        provider,
        timeUpdated: r.time_updated,
      };
    });
  } finally {
    db.close();
  }
}

/**
 * Parsea la linea session_meta del rollout de Codex (primera linea del JSONL).
 * Trae thread_source ('user' | 'subagent' | 'guardian_review') y, para
 * subagentes, el NOMBRE real en payload.source.subagent.other (ej: 'guardian').
 */
export function parseCodexSessionMeta(line: string | undefined): {
  threadSource?: string;
  subagentName?: string;
  sessionId?: string;
} {
  if (!line || !line.includes('session_meta')) return {};
  try {
    const evt = JSON.parse(line) as {
      payload?: {
        id?: string;
        session_id?: string;
        thread_source?: string;
        source?: { subagent?: { other?: string } };
      };
    };
    const rawId = evt.payload?.id ?? evt.payload?.session_id;
    return {
      threadSource: evt.payload?.thread_source,
      subagentName: evt.payload?.source?.subagent?.other,
      sessionId: typeof rawId === 'string' && rawId.length > 0 ? rawId : undefined,
    };
  } catch {
    return {};
  }
}

export function classifyCodexAgent(meta: { threadSource?: string; subagentName?: string }): {
  agent: 'orchestrator' | 'subagent';
  agentName?: string;
} {
  if (!meta.threadSource || meta.threadSource === 'user') return { agent: 'orchestrator' };
  return { agent: 'subagent', agentName: meta.subagentName || `subagent:${meta.threadSource}` };
}

/**
 * messageId DETERMINISTA para codex: el viejo `codex:${sessionId}:${ts}:${txns.length}`
 * usaba un indice relativo a la ventana filtrada del run (txns.length) -> un mismo
 * evento producia IDs distintos entre corridas y duplicaba filas. El ordinal del
 * evento DENTRO del archivo es estable (los rollouts son append-only) y el
 * basename ancla el orden si aparecen archivos nuevos.
 */
export function codexMessageId(sessionId: string, fileBase: string, evtIdx: number): string {
  return `codex:${sessionId}:${fileBase}:${evtIdx}`;
}

// ─── Fuente Codex (~/.codex/sessions + archived_sessions, .jsonl/.jsonl.zst) ──

export function codexSessionsDir(): string | null {
  const p = join(process.env.USERPROFILE || process.env.HOME || '', '.codex', 'sessions');
  return existsSync(p) ? p : null;
}

/**
 * Codex archiva sesiones cerradas en `~/.codex/archived_sessions` y las comprime
 * a `.jsonl.zst`. Medido 2026-11-17: la sesión activa se movió de `sessions/` a
 * `archived_sessions/` y el ingest (que solo miraba `sessions/*.jsonl`) quedó
 * ciego. Ambas raíces y ambos formatos son parte de la fuente real.
 */
export function codexSessionRoots(): string[] {
  const home = process.env.USERPROFILE || process.env.HOME || '';
  return [join(home, '.codex', 'sessions'), join(home, '.codex', 'archived_sessions')].filter(
    (dir) => existsSync(dir),
  );
}

/** Walk recursivo para rollouts, incluyendo archivos comprimidos zstd. */
export function walkJsonl(dir: string, acc: string[] = []): string[] {
  try {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) walkJsonl(p, acc);
      else if (
        e.isFile() &&
        e.name.startsWith('rollout-') &&
        (e.name.endsWith('.jsonl') || e.name.endsWith('.jsonl.zst'))
      )
        acc.push(p);
    }
  } catch {
    /* non-fatal */
  }
  return acc;
}

/** Lee un rollout completo, descomprimiendo zstd cuando corresponde. */
export function readRolloutText(file: string): string {
  const raw = readFileSync(file);
  if (file.endsWith('.zst')) return zstdDecompressSync(raw).toString('utf8');
  return raw.toString('utf8');
}

/**
 * Codex persiste eventos `token_count` con usage ACUMULADO (`total_token_usage`) y
 * DELTA del turno (`last_token_usage`). Ingerimos los deltas como transacciones.
 */
export function readCodexRollout(
  sinceMs = 0,
  roots = codexSessionRoots(),
): {
  sessions: SessionUsage[];
  txns: TransactionUsage[];
} {
  if (roots.length === 0) return { sessions: [], txns: [] };
  const bySession = new Map<string, SessionUsage>();
  const txns: TransactionUsage[] = [];
  for (const file of roots.flatMap((root) => walkJsonl(root))) {
    let lines: string[];
    try {
      lines = readRolloutText(file).trim().split('\n');
    } catch {
      continue;
    }
    const meta = parseCodexSessionMeta(lines.find((l) => l.includes('session_meta')));
    // Continuaciones archivadas usan `rollout-...-<parent>_<child>.jsonl.zst`:
    // el id del payload agrupa la conversación completa; el fallback toma el
    // último uuid del nombre (nunca 'codex-unknown' si hay uuid).
    const sessionId =
      meta.sessionId ??
      file.match(
        /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl(?:\.zst)?$/i,
      )?.[1] ??
      'codex-unknown';
    // `.zst` se elimina: al archivar/comprimir, el mismo archivo debe conservar
    // sus message IDs (si no, se duplicarían todas sus transacciones).
    const fileBase = (file.split(/[\\/]/).pop() ?? file).replace(/\.zst$/, '');
    const { agent, agentName } = classifyCodexAgent(meta);
    let evtIdx = 0;
    let previousTotal: number | undefined;
    for (const line of lines) {
      if (!line.includes('token_count')) continue;
      let evt: {
        timestamp?: string;
        payload?: {
          type?: string;
          info?: {
            total_token_usage?: { total_tokens?: number };
            last_token_usage?: {
              input_tokens?: number;
              output_tokens?: number;
              reasoning_output_tokens?: number;
              cached_input_tokens?: number;
              total_tokens?: number;
            };
          };
        };
      };
      try {
        evt = JSON.parse(line) as typeof evt;
      } catch {
        continue;
      }
      if (evt.payload?.type !== 'token_count' || !evt.payload.info) continue;
      const total = evt.payload.info.total_token_usage?.total_tokens;
      const repeated =
        total !== undefined && total > 0 && Number.isSafeInteger(total) && total === previousTotal;
      previousTotal = total;
      const u = evt.payload.info.last_token_usage;
      if (!u || ((u.input_tokens ?? 0) === 0 && (u.output_tokens ?? 0) === 0)) continue;
      // Ordinal por archivo ANTES del filtro incremental: el ID debe ser estable
      // entre corridas (el índice relativo a la ventana duplicaba/omitía filas).
      evtIdx++;
      // El host puede volver a informar el último consumo sin avanzar el acumulado.
      // Reservar su ordinal histórico, incluso antes del corte incremental.
      if (repeated) continue;
      const ts = evt.timestamp ? Date.parse(evt.timestamp) : 0;
      if (!Number.isFinite(ts) || ts < sinceMs) continue;
      txns.push({
        sessionId,
        messageId: codexMessageId(sessionId, fileBase, evtIdx),
        role: 'assistant',
        agent,
        agentName,
        model: 'codex',
        input: u.input_tokens ?? 0,
        output: u.output_tokens ?? 0,
        reasoning: u.reasoning_output_tokens ?? 0,
        cacheRead: u.cached_input_tokens ?? 0,
        cacheWrite: 0,
        cost: 0, // plan ChatGPT: sin costo metered
        timeCreated: ts,
      });
      const cur =
        bySession.get(sessionId) ??
        ({
          sessionId,
          tokensInput: 0,
          tokensOutput: 0,
          tokensReasoning: 0,
          tokensCacheRead: 0,
          tokensCacheWrite: 0,
          cost: 0,
          model: 'codex',
          provider: 'openai',
          timeUpdated: 0,
        } satisfies SessionUsage);
      cur.tokensInput += u.input_tokens ?? 0;
      cur.tokensOutput += u.output_tokens ?? 0;
      cur.tokensReasoning += u.reasoning_output_tokens ?? 0;
      cur.tokensCacheRead += u.cached_input_tokens ?? 0;
      cur.timeUpdated = Math.max(cur.timeUpdated, ts);
      bySession.set(sessionId, cur);
    }
  }
  return { sessions: [...bySession.values()], txns };
}

// ─── Fuente MiniMax Code (~/.minimax/v2/sqlite/runtime-state.sqlite) ──────────

export function minimaxDbPath(): string | null {
  const p = join(
    process.env.USERPROFILE || process.env.HOME || '',
    '.minimax',
    'v2',
    'sqlite',
    'runtime-state.sqlite',
  );
  return existsSync(p) ? p : null;
}

/**
 * MiniMax Code persiste usage por turno en `local_runtime_token_usage`.
 * `mavis` es el agente orquestador; explore/verifier/worker son subagentes.
 */
export function readMinimaxUsage(sinceMs = 0): {
  sessions: SessionUsage[];
  txns: TransactionUsage[];
} {
  const dbPath = minimaxDbPath();
  if (!dbPath) return { sessions: [], txns: [] };
  const db = new Database(dbPath, { readonly: true });
  try {
    const rows = db
      .prepare(
        `SELECT id, session_id, agent_name, turn_id, model, ts, input_tokens, output_tokens,
                reasoning_tokens, cache_read_tokens, cache_write_tokens, cost_usd
         FROM local_runtime_token_usage WHERE ts >= ? ORDER BY ts ASC`,
      )
      .all(sinceMs) as Array<{
      id: number;
      session_id: string;
      agent_name: string;
      turn_id: string | null;
      model: string | null;
      ts: number;
      input_tokens: number;
      output_tokens: number;
      reasoning_tokens: number;
      cache_read_tokens: number;
      cache_write_tokens: number;
      cost_usd: number | null;
    }>;
    const bySession = new Map<string, SessionUsage>();
    const txns: TransactionUsage[] = rows.map((r) => {
      const agent = r.agent_name && r.agent_name !== 'mavis' ? 'subagent' : 'orchestrator';
      const cur =
        bySession.get(r.session_id) ??
        ({
          sessionId: r.session_id,
          tokensInput: 0,
          tokensOutput: 0,
          tokensReasoning: 0,
          tokensCacheRead: 0,
          tokensCacheWrite: 0,
          cost: 0,
          model: r.model || 'MiniMax-M3',
          provider: 'minimax',
          timeUpdated: 0,
        } satisfies SessionUsage);
      cur.tokensInput += r.input_tokens;
      cur.tokensOutput += r.output_tokens;
      cur.tokensReasoning += r.reasoning_tokens;
      cur.tokensCacheRead += r.cache_read_tokens;
      cur.tokensCacheWrite += r.cache_write_tokens;
      cur.cost += r.cost_usd ?? 0;
      cur.timeUpdated = Math.max(cur.timeUpdated, r.ts);
      bySession.set(r.session_id, cur);
      return {
        sessionId: r.session_id,
        messageId: `minimax:${r.id}`,
        role: 'assistant',
        agent,
        agentName: r.agent_name || undefined,
        model: r.model || 'MiniMax-M3',
        input: r.input_tokens,
        output: r.output_tokens,
        reasoning: r.reasoning_tokens,
        cacheRead: r.cache_read_tokens,
        cacheWrite: r.cache_write_tokens,
        cost: r.cost_usd ?? 0,
        timeCreated: r.ts,
      };
    });
    return { sessions: [...bySession.values()], txns };
  } finally {
    db.close();
  }
}

/** Pasada de ingesta completa. Devuelve resumen. */
export interface TransactionUsage {
  sessionId: string;
  messageId: string;
  role: string;
  agent: 'orchestrator' | 'subagent';
  /** Nombre real del subagente cuando la fuente lo expone (codex/minimax) o etiqueta estable (zcode). */
  agentName?: string;
  model: string;
  input: number;
  output: number;
  reasoning: number;
  cacheRead: number;
  cacheWrite: number;
  cost: number;
  timeCreated: number;
}

/**
 * OpenCode nombra a los subagentes en la sesión hija: la columna `agent`
 * (cuando está poblada) o el sufijo `(@explore subagent)` del título. Las
 * transacciones históricas se ingirieron sin nombre → este helper permite
 * backfill sin inventar etiquetas.
 */
export function opencodeSubagentName(row: {
  agent?: string | null;
  title?: string | null;
}): string | undefined {
  const fromColumn = row.agent?.trim();
  if (fromColumn) return fromColumn;
  const m = row.title?.match(/\(@([A-Za-z0-9._-]+)\s+subagent\)/i);
  return m ? m[1] : undefined;
}

/**
 * Trazabilidad granular: lee los mensajes assistant con tokens reales de la
 * tabla `message` (data JSON) + jerarquía de sesiones (parent_id) para
 * distinguir orquestador (parent ROOT) de subagentes.
 */
export function readOpencodeTransactions(dbPath: string, sinceTimeCreated = 0): TransactionUsage[] {
  const db = new Database(dbPath, { readonly: true });
  try {
    // jerarquía: session_id -> es subagente si parent_id != 'ROOT'
    const sessions = db.prepare(`SELECT id, parent_id FROM session`).all() as Array<{
      id: string;
      parent_id: string | null;
    }>;
    const agentOf = new Map<string, 'orchestrator' | 'subagent'>();
    for (const s of sessions) {
      agentOf.set(s.id, !s.parent_id || s.parent_id === 'ROOT' ? 'orchestrator' : 'subagent');
    }
    const rows = db
      .prepare(
        `SELECT id, session_id, data, time_created FROM message
         WHERE data LIKE '%assistant%' AND time_created >= ? ORDER BY time_created ASC`,
      )
      .all(sinceTimeCreated) as Array<{
      id: string;
      session_id: string;
      data: string;
      time_created: number;
    }>;
    const out: TransactionUsage[] = [];
    for (const r of rows) {
      try {
        const d = JSON.parse(r.data) as {
          role?: string;
          modelID?: string;
          cost?: number;
          tokens?: {
            input?: number;
            output?: number;
            reasoning?: number;
            cache?: { read?: number; write?: number };
          };
        };
        if (d.role !== 'assistant' || !d.tokens) continue;
        out.push({
          sessionId: r.session_id,
          messageId: r.id,
          role: d.role,
          agent: agentOf.get(r.session_id) ?? 'orchestrator',
          model: d.modelID || '',
          input: d.tokens.input ?? 0,
          output: d.tokens.output ?? 0,
          reasoning: d.tokens.reasoning ?? 0,
          cacheRead: d.tokens.cache?.read ?? 0,
          cacheWrite: d.tokens.cache?.write ?? 0,
          cost: d.cost ?? 0,
          timeCreated: r.time_created,
        });
      } catch {
        /* línea malformada */
      }
    }
    return out;
  } finally {
    db.close();
  }
}
