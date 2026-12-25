/** Project-only Codex telemetry. No prompts, identifiers or outputs leave this process.
 * node --import tsx src/tokens/codex-window.ts [ISO end with timezone] [hours] [--delegation] [--economy] [--tools] [--summary]
 * node --import tsx src/tokens/codex-window.ts <end> <hours> --adoption [--compare-to <earlier end>]
 */
import { statSync } from 'node:fs';
import { toolCosts } from './codex-tool-costs.js';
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

export interface Usage {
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
    turn_id?: string;
    rate_limits?: { limit_id?: string; primary?: Limit; secondary?: Limit };
    effort?: string;
    cwd?: string;
    time_to_first_token_ms?: number;
    duration_ms?: number;
    info?: { total_token_usage?: Usage; last_token_usage?: Usage; model_context_window?: number };
  };
}
interface Limit {
  used_percent: number;
  resets_at: number;
  window_minutes: number;
}

function spend() {
  return { calls: 0, fresh: 0, cached: 0, output: 0 };
}
function economyTracker() {
  const turns = new Map<string, ReturnType<typeof spend>>();
  const roles = new Map<string, ReturnType<typeof spend>>();
  const sessions = new Map<string, ReturnType<typeof spend>>();
  const unassigned = spend();
  const samples = new Map<number, { at: number; used: number }[]>();
  function entry(map: typeof turns, key: string) {
    if (!map.has(key)) map.set(key, spend());
    return map.get(key)!;
  }
  function distribution(map: typeof turns) {
    const values = [...map.values()].sort((a, b) => b.fresh - a.fresh);
    const fresh = values.map((v) => v.fresh);
    return {
      count: values.length,
      p50Fresh: fresh.length ? percentile(fresh, 50) : null,
      p95Fresh: fresh.length ? percentile(fresh, 95) : null,
      topByFresh: values.slice(0, 3),
    };
  }
  return {
    record(session: string, turn: string | undefined, role: string, u: Usage) {
      for (const v of [
        entry(sessions, session),
        entry(roles, role),
        turn ? entry(turns, JSON.stringify([session, turn])) : unassigned,
      ]) {
        v.calls++;
        v.fresh += u.input_tokens - u.cached_input_tokens;
        v.cached += u.cached_input_tokens;
        v.output += u.output_tokens;
      }
    },
    quota(at: number, limits: NonNullable<Event['payload']>['rate_limits']) {
      if (limits?.limit_id !== 'codex') return;
      for (const l of [limits.primary, limits.secondary]) {
        if (
          l?.window_minutes !== 10080 ||
          !Number.isSafeInteger(l.resets_at) ||
          l.resets_at * 1000 <= at ||
          !Number.isFinite(l.used_percent) ||
          l.used_percent < 0 ||
          l.used_percent > 100
        )
          continue;
        if (!samples.has(l.resets_at)) samples.set(l.resets_at, []);
        samples.get(l.resets_at)!.push({ at, used: l.used_percent });
      }
    },
    result() {
      for (const list of samples.values()) list.sort((a, b) => a.at - b.at);
      return {
        billedCredits: null,
        sharedWeeklyQuota: [...samples]
          .sort(([a], [b]) => a - b)
          .map(([reset, list]) => {
            const first = list[0],
              last = list[list.length - 1];
            const comparable =
              first.at < last.at &&
              list.every(
                (s, i) =>
                  !i ||
                  (s.used >= list[i - 1].used &&
                    (s.at !== list[i - 1].at || s.used === list[i - 1].used)),
              );
            const overlap = [...samples].some(
              ([other, rows]) =>
                other !== reset && rows[0].at <= last.at && rows[rows.length - 1].at >= first.at,
            );
            return {
              reset,
              samples: list.length,
              firstMs: first.at,
              lastMs: last.at,
              changePoints: comparable && !overlap ? last.used - first.used : null,
            };
          }),
        byRole: Object.fromEntries(roles),
        sessions: distribution(sessions),
        turns: distribution(turns),
        unassigned,
      };
    },
  };
}
export const keys = [
  'input_tokens',
  'cached_input_tokens',
  'output_tokens',
  'reasoning_output_tokens',
  'total_tokens',
] as const;
export function valid(u?: Usage): u is Usage {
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
export function canonical(p: string) {
  const path = resolve(p);
  return process.platform === 'win32' ? path.toLowerCase() : path;
}

export function codexWindow(
  files: Iterable<string>,
  cwd: string,
  start: number,
  end: number,
  includeDelegation = false,
  includeEconomy = false,
  includeTools = false,
  adoption = false,
) {
  const tools = includeTools || adoption ? toolCosts(adoption) : undefined;
  const growth: number[] = [];
  const economy = includeEconomy ? economyTracker() : undefined;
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
    let turn: string | undefined;
    let prior: { input: number; at: number; profile: string; window?: number } | undefined;
    let profile = 'unknown',
      previous: Usage | undefined;
    for (const line of lines) {
      if (
        !/turn_context|token_count|compacted|task_complete/.test(line) &&
        !((economy || tools) && line.includes('task_started')) &&
        !(tools && line.includes('response_item') && line.includes('call_id'))
      )
        continue;
      let event: Event;
      try {
        event = JSON.parse(line) as Event;
      } catch {
        prior = undefined;
        malformed++;
        continue;
      }
      const p = event?.payload;
      if (tools && event?.type === 'response_item' && p) {
        const time = Date.parse(event.timestamp);
        if (time >= start && time < end) tools.record(meta.sessionId, turn, p);
        continue;
      }
      if (economy || tools) {
        if (
          event?.type === 'turn_context' ||
          (event?.type === 'event_msg' && p?.type === 'task_started')
        )
          turn = typeof p?.turn_id === 'string' ? p.turn_id : undefined;
        if (
          event?.type === 'event_msg' &&
          p?.type === 'task_complete' &&
          (!p.turn_id || p.turn_id === turn)
        )
          turn = undefined;
      }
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
        prior = undefined;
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
        prior = undefined;
        duplicates++;
        continue;
      }
      seen.add(key);
      const groups = [total, group(daily, getLocalDayKey(new Date(at))), group(profiles, profile)];
      if (compact) {
        prior = undefined;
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
      economy?.quota(at, p?.rate_limits);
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
        prior = undefined;
        continue;
      }
      if (adoption) {
        if (
          prior &&
          prior.at <= at &&
          prior.profile === profile &&
          prior.window === info.model_context_window
        )
          growth.push(u.input_tokens - prior.input);
        prior = { input: u.input_tokens, at, profile, window: info.model_context_window };
      }
      economy?.record(meta.sessionId, turn, role, u);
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
    ...(tools && includeTools ? { tools: tools.result() } : {}),
    ...(adoption && tools
      ? {
          adoption: {
            ...tools.adoption(),
            transitions: growth.length,
            meanInputDelta: growth.length
              ? growth.reduce((sum, n) => sum + n, 0) / growth.length
              : null,
            p50InputDelta: growth.length ? percentile(growth, 50) : null,
            p95InputDelta: growth.length ? percentile(growth, 95) : null,
            compactionsPer1000: total.inputSizes.length
              ? (1000 * total.compactions) / total.inputSizes.length
              : null,
          },
        }
      : {}),
    daily: rows(daily),
    profiles: rows(profiles),
    ...(economy ? { economy: economy.result() } : {}),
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

export function* recentRollouts(start: number) {
  for (const root of codexSessionRoots())
    for (const file of walkJsonl(root)) {
      if (includeRollout(file, statSync(file).mtimeMs, start, process.env.CODEX_THREAD_ID))
        yield readRolloutText(file);
    }
}

export function workspaceWindow(
  start: number,
  end: number,
  delegation = false,
  economy = false,
  tools = false,
  adoption = false,
) {
  return codexWindow(
    recentRollouts(start),
    process.cwd(),
    start,
    end,
    delegation,
    economy,
    tools,
    adoption,
  );
}

export function windowSummary(report: ReturnType<typeof codexWindow>) {
  const { daily, profiles, ...rest } = report;
  return { ...rest, days: Object.keys(daily).length, profileCount: Object.keys(profiles).length };
}

export function adoptionSummary(report: ReturnType<typeof codexWindow>) {
  const { start, endExclusive, total, adoption, malformed, duplicates, unscoped, profiles } =
    report;
  if (!adoption) throw Error('Missing adoption data');
  const { sessions, calls, fresh, p50Input, p95Input, compactions, invalid } = total;
  return {
    start,
    endExclusive,
    sessions,
    calls,
    freshPerCall: calls ? fresh / calls : null,
    p50Input,
    p95Input,
    compactions,
    ...adoption,
    profiles: Object.fromEntries(
      Object.entries(profiles)
        .filter(([, p]) => p.calls)
        .map(([k, p]) => [k, p.calls]),
    ),
    invalid,
    malformed,
    duplicates,
    unscoped,
  };
}

export function compareAdoption(
  before: ReturnType<typeof adoptionSummary>,
  after: ReturnType<typeof adoptionSummary>,
) {
  const span = (r: typeof before) => Date.parse(r.endExclusive) - Date.parse(r.start);
  if (span(before) !== span(after) || Date.parse(before.endExclusive) > Date.parse(after.start))
    throw Error('Expected equal, nonoverlapping windows');
  const diff = (
    key: 'freshPerCall' | 'meanInputDelta' | 'compactionsPer1000' | 'excerptHintPct',
  ) => {
    const a = after[key],
      b = before[key];
    return a === null || b === null ? null : a - b;
  };
  return {
    before,
    after,
    delta: {
      freshPerCall: diff('freshPerCall'),
      meanInputDelta: diff('meanInputDelta'),
      compactionsPer1000: diff('compactionsPer1000'),
      excerptHintPoints: diff('excerptHintPct'),
    },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  const compare = args.indexOf('--compare-to');
  const earlier = compare < 0 ? undefined : args.splice(compare, 2)[1];
  const adoption = args.includes('--adoption');
  if (compare >= 0 && (!adoption || !earlier || !/(Z|[+-]\d\d:\d\d)$/.test(earlier)))
    throw Error('Expected --adoption --compare-to <ISO end with timezone>');
  const [cutoff, hours = '72', extra] = args.filter(
    (arg) => !['--delegation', '--economy', '--tools', '--summary', '--adoption'].includes(arg),
  );
  if (extra !== undefined) throw Error('Unexpected argument');
  if (cutoff && !/(Z|[+-]\d\d:\d\d)$/.test(cutoff)) throw Error('Include UTC offset or Z');
  const end = cutoff ? Date.parse(cutoff) : Date.now(),
    start = end - Math.round(Number(hours) * 3600000);
  if (earlier && (!Number.isFinite(Date.parse(earlier)) || Date.parse(earlier) > start))
    throw Error('Expected an earlier, nonoverlapping baseline');
  const report = workspaceWindow(
    start,
    end,
    process.argv.includes('--delegation'),
    process.argv.includes('--economy'),
    process.argv.includes('--tools'),
    adoption,
  );
  if (earlier) {
    const until = Date.parse(earlier);
    const before = workspaceWindow(until - (end - start), until, false, false, false, true);
    console.log(JSON.stringify(compareAdoption(adoptionSummary(before), adoptionSummary(report))));
  } else {
    const compact = process.argv.includes('--summary');
    console.log(compact ? JSON.stringify(windowSummary(report)) : JSON.stringify(report, null, 2));
  }
}
