/**
 * Cache de resultados de tools MCP READ-ONLY por el puente (2026-11-27).
 *
 * POR QUÉ (diagnóstico del owner: "tenemos mecanismos de cache y no se usan"):
 * el stack tenía capas de cache semántico HUÉRFANAS (orchestrator-cache-* sin
 * un solo import) y el único cache con hit-rate real es el provider-side.
 * Donde este stack SÍ repite trabajo medible es en las tools READ-ONLY del
 * puente: la misma llamada idéntica (list_tokens, mem_list_projects,
 * fetch_url...) re-ejecuta el server y su resultado vuelve a entrar al
 * contexto del agente costando tokens y latencia. Un cache exacto
 * (server+tool+args) con TTL corto y DENY-BY-DEFAULT captura ese patrón sin
 * riesgo: una tool de escritura jamás se cachea porque no está en la política.
 *
 * DISEÑO:
 *  - deny-by-default: solo las entradas declaradas en config/mcp-cache-policy.json
 *    se cachean (server+tool exactos, TTL por entrada).
 *  - key exacta: sha256 de los args normalizados — sin semántica, sin embeddings,
 *    sin riesgo de devolver una respuesta contextualmente equivocada.
 *  - file-backed (.runtime/mcp-cache/): el puente es one-shot por invocación,
 *    un cache en memoria moriría entre llamadas.
 *  - métricas visibles: cada hit/miss/expiry queda en .runtime/mcp-cache-stats.jsonl
 *    y `npm run mcp:usage` las resume.
 */
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  appendFileSync,
  writeFileSync,
  unlinkSync,
} from 'node:fs';
import { join } from 'node:path';

const ROOT = process.cwd();

/** Rutas derivadas del root parametrizado (los tests usan tmpdir). */
function cacheDir(root = ROOT): string {
  return join(root, '.runtime', 'mcp-cache');
}
function statsLogPath(root = ROOT): string {
  return join(root, '.runtime', 'mcp-cache-stats.jsonl');
}
function policyPath(root = ROOT): string {
  return join(root, 'config', 'mcp-cache-policy.json');
}

export interface CachePolicyEntry {
  server: string;
  tool: string;
  ttlMinutes: number;
}

export interface CachePolicy {
  version?: number;
  $comment?: string;
  entries?: CachePolicyEntry[];
}

/** Política deny-by-default: mapa `server/tool` -> TTL en minutos. */
export function readCachePolicy(root = ROOT): Map<string, number> {
  const map = new Map<string, number>();
  const path = policyPath(root);
  if (!existsSync(path)) return map;
  try {
    const policy = JSON.parse(readFileSync(path, 'utf-8')) as CachePolicy;
    for (const entry of policy.entries ?? []) {
      if (
        typeof entry.server === 'string' &&
        typeof entry.tool === 'string' &&
        Number.isFinite(entry.ttlMinutes) &&
        entry.ttlMinutes > 0
      ) {
        map.set(`${entry.server}/${entry.tool}`, entry.ttlMinutes);
      }
    }
  } catch {
    /* política ilegible: sin cache (deny-by-default) */
  }
  return map;
}

/**
 * Stringify estable: claves ordenadas recursivamente — el mismo args con otro
 * orden de inserción produce la MISMA key (un cache que depende del orden de
 * las claves del JSON del llamador tendría miss-rate espurio).
 */
function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(',')}}`;
}

/** Key exacta: args normalizados (claves ordenadas) -> sha256 corto. */
export function cacheKey(server: string, tool: string, args: Record<string, unknown>): string {
  const normalized = stableStringify(args ?? {});
  const digest = createHash('sha256').update(`${server}/${tool}\n${normalized}`).digest('hex');
  return digest.slice(0, 16);
}

function cacheFilePath(server: string, tool: string, key: string, root = ROOT): string {
  return join(cacheDir(root), `${server}__${tool}__${key}.json`);
}

export interface CachedLookup<T> {
  outcome: T;
  ageMs: number;
}

/**
 * Devuelve el outcome cacheado si existe, está fresco y la política lo
 * permite; null en cualquier otro caso (y borra el archivo vencido).
 */
export function lookupCached<T extends { ok: boolean }>(
  server: string,
  tool: string,
  args: Record<string, unknown>,
  root = ROOT,
): CachedLookup<T> | null {
  const ttl = readCachePolicy(root).get(`${server}/${tool}`);
  if (!ttl) return null; // deny-by-default
  const path = cacheFilePath(server, tool, cacheKey(server, tool, args), root);
  if (!existsSync(path)) return null;
  try {
    const entry = JSON.parse(readFileSync(path, 'utf-8')) as {
      savedAt: number;
      ttlMinutes: number;
      outcome: T;
    };
    const ageMs = Date.now() - entry.savedAt;
    const effectiveTtl = Math.min(entry.ttlMinutes, ttl) * 60_000;
    if (!Number.isFinite(entry.savedAt) || ageMs < 0 || ageMs > effectiveTtl) {
      unlinkSync(path); // vencido: fuera
      recordCacheEvent('expired', server, tool, 0, root);
      return null;
    }
    if (!entry.outcome?.ok) return null; // jamás servimos un error cacheado
    return { outcome: entry.outcome, ageMs };
  } catch {
    try {
      unlinkSync(path);
    } catch {
      /* best-effort */
    }
    return null;
  }
}

/** Guarda el outcome (solo llamadas OK) si la política permite esta tool. */
export function storeCached<T>(
  server: string,
  tool: string,
  args: Record<string, unknown>,
  outcome: T & { ok: boolean },
  root = ROOT,
): boolean {
  const ttl = readCachePolicy(root).get(`${server}/${tool}`);
  if (!ttl || !outcome?.ok) return false;
  try {
    mkdirSync(cacheDir(root), { recursive: true });
    writeFileSync(
      cacheFilePath(server, tool, cacheKey(server, tool, args), root),
      JSON.stringify({ savedAt: Date.now(), ttlMinutes: ttl, outcome }) + '\n',
      'utf-8',
    );
    recordCacheEvent('stored', server, tool, (outcome as { ms?: number }).ms ?? 0, root);
    return true;
  } catch {
    return false;
  }
}

export type CacheEventKind = 'hit' | 'expired' | 'stored';

/** Estadística por evento: la visibilidad que el cache anterior nunca tuvo. */
export function recordCacheEvent(
  kind: CacheEventKind,
  server: string,
  tool: string,
  msSaved: number,
  root = ROOT,
): void {
  try {
    mkdirSync(join(root, '.runtime'), { recursive: true });
    appendFileSync(
      statsLogPath(root),
      JSON.stringify({ at: new Date().toISOString(), kind, server, tool, msSaved }) + '\n',
      'utf-8',
    );
  } catch {
    /* perder una línea de stats no puede romper la llamada */
  }
}

export interface CacheStatsSummary {
  hits: number;
  expired: number;
  stored: number;
  msSavedTotal: number;
  byTool: Record<string, { hits: number; msSaved: number }>;
}

/** Resumen de stats (ventana opcional en días) para `mcp:usage`. */
export function summarizeCacheStats(days = 7, root = ROOT): CacheStatsSummary {
  const summary: CacheStatsSummary = {
    hits: 0,
    expired: 0,
    stored: 0,
    msSavedTotal: 0,
    byTool: {},
  };
  if (!existsSync(statsLogPath(root))) return summary;
  const since = Date.now() - days * 86_400_000;
  try {
    for (const line of readFileSync(statsLogPath(root), 'utf-8').split('\n')) {
      if (!line.trim()) continue;
      try {
        const e = JSON.parse(line) as {
          at: string;
          kind: CacheEventKind;
          server: string;
          tool: string;
          msSaved?: number;
        };
        if (Date.parse(e.at) < since) continue;
        if (e.kind === 'hit') summary.hits += 1;
        else if (e.kind === 'expired') summary.expired += 1;
        else if (e.kind === 'stored') summary.stored += 1;
        if (e.kind === 'hit') {
          const saved = e.msSaved ?? 0;
          summary.msSavedTotal += saved;
          const bucket = (summary.byTool[`${e.server}/${e.tool}`] ??= { hits: 0, msSaved: 0 });
          bucket.hits += 1;
          bucket.msSaved += saved;
        }
      } catch {
        continue;
      }
    }
  } catch {
    /* log ilegible: stats vacías */
  }
  return summary;
}
