/** Project-only Codex telemetry. No prompts, identifiers or outputs leave this process.
 * node --import tsx src/tokens/codex-window.ts [ISO end with timezone] [hours] [--delegation]
 */
import { statSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { getLocalDayKey } from './local-day.js';
import { percentile } from './token-efficiency-report.js';
import {
  classifyCodexAgent,
  codexSessionRoots,
  parseCodexSessionMeta,
  readRolloutText,
  walkJsonl,
} from './token-ingest/readers.js';

interface Usage {
  input_tokens: number;
  cached_input_tokens: number;
  output_tokens: number;
  reasoning_output_tokens: number;
  total_tokens: number;
}
interface Event {
  type: string;
  timestamp: string;
  payload?: {
    type?: string;
    model?: string;
    effort?: string;
    cwd?: string;
    time_to_first_token_ms?: number;
    duration_ms?: number;
    info?: { total_token_usage?: Usage; last_token_usage?: Usage; model_context_window?: number };
  };
}
const keys = [
  'input_tokens',
  'cached_input_tokens',
  'output_tokens',
  'reasoning_output_tokens',
  'total_tokens',
] as const;
function valid(u?: Usage): u is Usage {
  return (
    !!u &&
    keys.every((k) => Number.isSafeInteger(u[k]) && u[k] >= 0) &&
    u.cached_input_tokens <= u.input_tokens &&
    u.total_tokens === u.input_tokens + u.output_tokens &&
    u.reasoning_output_tokens <= u.output_tokens
  );
}

function bucket() {
  return {
    input: 0,
    cached: 0,
    output: 0,
    reasoning: 0,
    compactions: 0,
    subagentCalls: 0,
    unchanged: 0,
    unchangedLastTokens: 0,
    invalid: 0,
    inputSizes: [] as number[],
    firstToken: [] as number[],
    sessions: new Set<string>(),
    windows: new Set<number>(),
  };
}
type Bucket = ReturnType<typeof bucket>;
function summarize(b: Bucket) {
  const { inputSizes, firstToken, sessions, windows, ...counts } = b;
  const fresh = b.input - b.cached;
  return {
    ...counts,
    sessions: sessions.size,
    calls: inputSizes.length,
    total: b.input + b.output,
    fresh,
    freshPerCall: inputSizes.length ? Math.round(fresh / inputSizes.length) : null,
    cachePct: b.input ? +((100 * b.cached) / b.input).toFixed(3) : null,
    p50Input: inputSizes.length ? percentile(inputSizes, 50) : null,
    p95Input: inputSizes.length ? percentile(inputSizes, 95) : null,
    windows: [...windows],
    firstTokenSamples: firstToken.length,
    p50FirstTokenMs: firstToken.length ? percentile(firstToken, 50) : null,
    p95FirstTokenMs: firstToken.length ? percentile(firstToken, 95) : null,
  };
}
function group(map: Map<string, Bucket>, key: string) {
  if (!map.has(key)) map.set(key, bucket());
  return map.get(key)!;
}
function rows(map: Map<string, Bucket>) {
  return Object.fromEntries(
    [...map].sort(([a], [b]) => a.localeCompare(b)).map(([name, b]) => [name, summarize(b)]),
  );
}
function canonical(p: string) {
  const path = resolve(p);
  return process.platform === 'win32' ? path.toLowerCase() : path;
}

export function codexWindow(
  files: Iterable<string>,
  cwd: string,
  start: number,
  end: number,
  includeDelegation = false,
) {
  // Observed role and turn configuration only. Neither proves which router dispatched it.
  const roles = new Map<
    string,
    {
      role: string;
      profile: string;
      calls: number;
      sessions: Set<string>;
      completed: number;
      durations: number[];
    }
  >();
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start)
    throw Error('Invalid interval');
  const total = bucket(),
    daily = new Map<string, Bucket>(),
    profiles = new Map<string, Bucket>();
  const seen = new Set<string>();
  let malformed = 0,
    unscoped = 0,
    duplicates = 0;
  for (const raw of files) {
    const lines = raw.trim().split('\n');
    const meta = parseCodexSessionMeta(lines[0]);
    if (!meta.sessionId) {
      unscoped++;
      continue;
    }
    const first = JSON.parse(lines[0]) as Event;
    if (first.type !== 'session_meta' || !first.payload?.cwd) {
      unscoped++;
      continue;
    }
    if (canonical(first.payload.cwd) !== canonical(cwd)) continue;
    const subagent = classifyCodexAgent(meta).agent === 'subagent';
    const role =
      meta.threadSource === 'subagent'
        ? 'subagent'
        : meta.threadSource === 'user'
          ? 'orchestrator'
          : 'other';
    let profile = 'unknown',
      previous: Usage | undefined;
    for (const line of lines) {
      if (!/turn_context|token_count|compacted|task_complete/.test(line)) continue;
      let event: Event;
      try {
        event = JSON.parse(line) as Event;
      } catch {
        malformed++;
        continue;
      }
      const p = event?.payload;
      if (event?.type === 'turn_context') {
        profile = (p?.model || 'unknown') + ' ' + (p?.effort || 'unknown');
        continue;
      }
      const compact = event?.type === 'compacted';
      if (
        !compact &&
        !(event?.type === 'event_msg' && (p?.type === 'token_count' || p?.type === 'task_complete'))
      )
        continue;
      const at = Date.parse(event.timestamp);
      if (!Number.isFinite(at)) {
        malformed++;
        continue;
      }
      if (at >= end) continue;
      const info = p?.info;
      const prev = previous;
      const current = info?.total_token_usage;
      if (valid(current)) previous = current;
      if (at < start) continue;
      const key = [
        meta.sessionId,
        event.timestamp,
        compact ? 'compact' : p?.type,
        current?.total_tokens,
      ].join('/');
      if (seen.has(key)) {
        duplicates++;
        continue;
      }
      seen.add(key);
      const groups = [total, group(daily, getLocalDayKey(new Date(at))), group(profiles, profile)];
      if (compact) {
        for (const b of groups) b.compactions++;
        continue;
      }
      const roleKey = role + ' ' + profile;
      const activity = includeDelegation
        ? (roles.get(roleKey) ?? {
            role,
            profile,
            calls: 0,
            sessions: new Set<string>(),
            completed: 0,
            durations: [] as number[],
          })
        : null;
      if (p?.type === 'task_complete') {
        if (activity) {
          activity.completed++;
          activity.sessions.add(meta.sessionId);
          const duration = p.duration_ms;
          if (typeof duration === 'number' && Number.isFinite(duration) && duration >= 0)
            activity.durations.push(duration);
          roles.set(roleKey, activity);
        }
        const ms = p.time_to_first_token_ms;
        if (typeof ms === 'number' && ms >= 0) for (const b of groups) b.firstToken.push(ms);
        continue;
      }
      if (!info) continue; // Quota-only notification.
      const u = info.last_token_usage;
      if (prev && valid(current) && keys.every((k) => current[k] === prev[k])) {
        for (const b of groups) {
          b.unchanged++;
          b.unchangedLastTokens += valid(u) ? u.total_tokens : 0;
        }
        continue;
      }
      // Reject resets, missing deltas and unexplained jumps instead of assigning them to one call.
      if (
        !valid(u) ||
        !valid(current) ||
        !keys.every((k) => current[k] - (prev?.[k] ?? 0) === u[k])
      ) {
        for (const b of groups) b.invalid++;
        continue;
      }
      if (activity) {
        activity.calls++;
        activity.sessions.add(meta.sessionId);
        roles.set(roleKey, activity);
      }
      for (const b of groups) {
        b.sessions.add(meta.sessionId);
        b.input += u.input_tokens;
        b.cached += u.cached_input_tokens;
        b.output += u.output_tokens;
        b.reasoning += u.reasoning_output_tokens;
        b.inputSizes.push(u.input_tokens);
        if (info.model_context_window) b.windows.add(info.model_context_window);
        if (subagent) b.subagentCalls++;
      }
    }
  }
  return {
    start: new Date(start).toISOString(),
    endExclusive: new Date(end).toISOString(),
    zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    malformed,
    unscoped,
    duplicates,
    total: summarize(total),
    daily: rows(daily),
    profiles: rows(profiles),
    ...(includeDelegation
      ? {
          delegation: [...roles]
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([, r]) => ({
              role: r.role,
              profile: r.profile,
              calls: r.calls,
              sessions: r.sessions.size,
              completed: r.completed,
              medianDurationMs: r.durations.length ? percentile(r.durations, 50) : null,
            })),
        }
      : {}),
  };
}

// Windows can defer mtime updates until the writer closes its handle.
// Event timestamps and project membership are still validated by codexWindow.
export function includeRollout(file: string, mtime: number, start: number, active?: string) {
  return mtime >= start || (!!active && file.endsWith('-' + active + '.jsonl'));
}

export function workspaceWindow(start: number, end: number, delegation = false) {
  function* recent() {
    for (const root of codexSessionRoots())
      for (const file of walkJsonl(root)) {
        if (includeRollout(file, statSync(file).mtimeMs, start, process.env.CODEX_THREAD_ID))
          yield readRolloutText(file);
      }
  }
  return codexWindow(recent(), process.cwd(), start, end, delegation);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [cutoff, hours = '72'] = process.argv.slice(2).filter((arg) => arg !== '--delegation');
  if (cutoff && !/(Z|[+-]\d\d:\d\d)$/.test(cutoff)) throw Error('Include UTC offset or Z');
  const end = cutoff ? Date.parse(cutoff) : Date.now(),
    start = end - Number(hours) * 3600000;
  console.log(
    JSON.stringify(workspaceWindow(start, end, process.argv.includes('--delegation')), null, 2),
  );
}
