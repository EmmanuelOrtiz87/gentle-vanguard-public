/** Local delivery accounting. No messages, session identifiers or fingerprints in the report. */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { manualVersion, summarizeReinjection } from './codex-reinjection.js';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { canonical, keys, recentRollouts, valid, type Usage } from './codex-window.js';
import { parseCodexSessionMeta } from './token-ingest/readers.js';
import { percentile } from './token-efficiency-report.js';
import { contextSources, summarizeSources, sessionRecovery } from './codex-context-sources.js';

function task(id: string, session: string, started: number) {
  return {
    id,
    session,
    started,
    profile: '',
    prompt: '',
    replies: '',
    followups: 0,
    ambiguous: false,
    bad: false,
    compactions: 0,
    firstFresh: [] as number[],
    recentFresh: [] as number[],
    atCut: undefined as number | undefined,
    responses: new Set<string>(),
    sources: contextSources(),
    usage: undefined as Usage | undefined,
    firstInput: 0,
    startup: undefined as 'baseline' | 'current' | 'unknown' | 'ineligible' | undefined,
    startupSeen: false,
  };
}
type Task = ReturnType<typeof task>;
type Delivery = Task & { usage: Usage };

// Compare first calls only. Never pool unrelated versions under "baseline".
function startupCosts(rows: Delivery[]) {
  const groups = new Map<string, { current: number[]; baseline: number[] }>();
  const counts = { current: 0, baseline: 0, unknown: 0, ineligible: 0 };
  const seen = new Set<string>();
  const firstCallFresh = { baseline: 0, current: 0 };
  for (const row of rows) {
    const version = row.startup;
    if (!version || seen.has(row.session)) continue;
    seen.add(row.session);
    if (version === 'ineligible' || row.ambiguous || !row.firstFresh.length) {
      counts.ineligible++;
      continue;
    }
    counts[version]++;
    if (version === 'unknown') continue;
    firstCallFresh[version] += row.firstFresh[0];
    if (!row.profile || !row.prompt || row.followups) continue;
    const key = row.profile + '/' + row.prompt;
    const group = groups.get(key) ?? { current: [] as number[], baseline: [] as number[] };
    group[version].push(row.firstFresh[0]);
    groups.set(key, group);
  }
  const mean = (calls: number[]) => calls.reduce((sum, n) => sum + n, 0) / calls.length;
  const matchedRequests = [...groups.values()]
    .filter((g) => g.current.length && g.baseline.length)
    .map(({ current, baseline }) => ({
      currentSessions: current.length,
      baselineSessions: baseline.length,
      currentMeanFresh: mean(current),
      baselineMeanFresh: mean(baseline),
      freshSaved: mean(baseline) - mean(current),
    }));
  return {
    ...counts,
    firstCallFresh: {
      baseline: counts.baseline ? firstCallFresh.baseline : null,
      current: counts.current ? firstCallFresh.current : null,
    },
    matchedRequests,
  };
}

function stats(rows: Delivery[]) {
  const fresh = rows.map((r) => r.usage.input_tokens - r.usage.cached_input_tokens);
  const sum = (fn: (r: Delivery) => number) => rows.reduce((n, r) => n + fn(r), 0);
  const mean = (fn: (r: Delivery) => number) => (rows.length ? sum(fn) / rows.length : null);
  return {
    tasks: rows.length,
    sessions: new Set(rows.map((r) => r.session)).size,
    calls: sum((r) => r.responses.size),
    compactions: sum((r) => r.compactions),
    withFollowups: sum((r) => Number(r.followups > 0)),
    meanFirstInput: mean((r) => r.firstInput),
    meanFresh: mean((r) => r.usage.input_tokens - r.usage.cached_input_tokens),
    medianFresh: fresh.length ? percentile(fresh, 50) : null,
    meanCached: mean((r) => r.usage.cached_input_tokens),
    meanOutput: mean((r) => r.usage.output_tokens),
    meanTotal: mean((r) => r.usage.total_tokens),
  };
}

function cohorts(rows: Delivery[]) {
  const groups = new Map<string, Map<string, Delivery[]>>();
  for (const r of rows) {
    if (!r.prompt || !r.profile || r.ambiguous) continue;
    const key = r.profile + '/' + r.prompt;
    const sessions = groups.get(key) ?? new Map<string, Delivery[]>();
    const items = sessions.get(r.session) ?? [];
    items.push(r);
    sessions.set(r.session, items);
    groups.set(key, sessions);
  }
  return [...groups.values()]
    .filter((s) => s.size >= 2)
    .map((s) => {
      const sessions = [...s.values()];
      const sequences = new Map<string, Set<string>>();
      for (const row of sessions.flat()) {
        const seen = sequences.get(row.replies) ?? new Set<string>();
        seen.add(row.session);
        sequences.set(row.replies, seen);
      }
      return {
        profile: sessions[0][0].profile,
        bySession: sessions.map((items) => ({
          ...stats(items),
          sources: summarizeSources(items),
          deliveries: items.map((r) => ({
            calls: r.responses.size,
            fresh: r.usage.input_tokens - r.usage.cached_input_tokens,
            output: r.usage.output_tokens,
            compactions: r.compactions,
            followups: r.followups,
          })),
        })),
        identicalSequences: [...sequences.values()].filter((ids) => ids.size >= 2).length,
      };
    });
}

export function completedTasks(
  files: Iterable<string>,
  cwd: string,
  start: number,
  end: number,
  manual?: string,
  baseline?: string,
) {
  const expectedManual = manual?.replaceAll('\r\n', '\n').trim();
  const prior = baseline?.replaceAll('\r\n', '\n').trim();
  if (baseline !== undefined && (!prior || !expectedManual || prior === expectedManual))
    throw Error('Expected two distinct non-empty manuals');
  if (!Number.isFinite(start) || !Number.isFinite(end) || start >= end)
    throw Error('Invalid interval');
  const completed = new Map<string, Delivery>();
  // Different requests can straddle a cut. Keep these costs out of savings estimates.
  const crossTurn = { terminalCuts: 0, pairs: 0, beforeFresh: 0, afterFresh: 0 };
  const sumFresh = (calls: number[]) => calls.reduce((total, n) => total + n, 0);
  const excluded = { partial: 0, aborted: 0, invalid: 0, noAnswer: 0, duplicates: 0, malformed: 0 };
  for (const raw of files) {
    const lines = raw.split('\n');
    const meta = parseCodexSessionMeta(lines[0]);
    if (!meta.sessionId || meta.threadSource !== 'user') continue;
    const head = JSON.parse(lines[0]);
    if (
      head.type !== 'session_meta' ||
      !head.payload.cwd ||
      canonical(head.payload.cwd) !== canonical(cwd) ||
      head.payload.forked_from_id
    )
      continue;
    let active: Task | undefined;
    let firstTurn = true;
    let pending: { profile: string; fresh: number; ended: number } | undefined;
    let previous: typeof pending;
    for (const line of lines) {
      if (!line) continue;
      let event;
      try {
        event = JSON.parse(line);
      } catch {
        firstTurn = false;
        excluded.malformed++;
        pending = undefined;
        if (active) active.bad = true;
        continue;
      }
      const at = Date.parse(event?.timestamp);
      if (!Number.isFinite(at)) {
        firstTurn = false;
        pending = undefined;
        if (active) active.bad = true;
        continue;
      }
      if (at < start || at >= end) {
        if (event.type === 'event_msg' && event.payload?.type === 'task_started') firstTurn = false;
        continue;
      }
      const p = event.payload;
      if (!p) continue;
      const kind = event.type === 'event_msg' ? p.type : event.type;
      if (
        pending &&
        ['compacted', 'turn_aborted', 'token_usage_record', 'task_complete'].includes(kind)
      )
        pending = undefined;
      if (kind === 'task_started') {
        previous = pending;
        pending = undefined;
        if (active) excluded.partial++;
        active =
          p.turn_id && p.root_turn_id === p.turn_id
            ? task(p.turn_id, meta.sessionId, at)
            : undefined;
        if (prior && active && firstTurn) active.startup = 'unknown';
        firstTurn = false;
        continue;
      }
      const r: Task | undefined = active;
      if (!r) continue;
      if (kind === 'turn_aborted') {
        excluded.aborted++;
        active = undefined;
        continue;
      }
      if (kind === 'response_item') r.sources.item(p);
      if (kind === 'compacted') {
        r.atCut = r.recentFresh.length === 5 ? sumFresh(r.recentFresh) : undefined;
        r.recentFresh = [];
        r.compactions++;
        r.sources.reset('compacted', p.replacement_history, expectedManual);
      }
      if (kind === 'turn_context') {
        const profile = p.model && p.effort ? p.model + ' ' + p.effort : '';
        if (r.profile && r.profile !== profile) r.sources.reset('profileChange');
        if (p.turn_id !== r.id || (r.profile && r.profile !== profile)) r.ambiguous = true;
        r.profile = profile;
      }
      if (kind === 'response_item' && p.role === 'user' && Array.isArray(p.content)) {
        for (const part of p.content) {
          if (part?.type !== 'input_text' || typeof part.text !== 'string') {
            r.ambiguous = true;
            continue;
          }
          const text = part.text.trim();
          if (r.startup && text.startsWith('# AGENTS.md instructions')) {
            if (r.usage || r.prompt || r.startupSeen || r.startup === 'ineligible') {
              r.startup = 'ineligible';
              continue;
            }
            r.startupSeen = true;
            const wrapper = [{ type: 'message', role: 'user', content: [part] }];
            r.startup =
              manualVersion(wrapper, expectedManual) === 'current'
                ? 'current'
                : manualVersion(wrapper, prior) === 'current'
                  ? 'baseline'
                  : 'unknown';
          }
          if (
            !text ||
            text.startsWith('# AGENTS.md instructions') ||
            text.startsWith('<environment_context>')
          )
            continue;
          if (r.prompt) {
            r.followups++;
            r.replies = createHash('sha256').update(r.replies).update(text).digest('hex');
            continue;
          }
          if (text.startsWith('<')) {
            r.ambiguous = true;
            continue;
          }
          r.prompt = createHash('sha256').update(text).digest('hex');
        }
      }
      if (kind === 'token_usage_record') {
        if (
          p.turn_id !== r.id ||
          !p.response_id ||
          r.responses.has(p.response_id) ||
          !valid(p.usage) ||
          !valid(p.turn_token_usage) ||
          !keys.every((k) => (r.usage?.[k] ?? 0) + p.usage[k] === p.turn_token_usage[k])
        ) {
          r.bad = true;
          continue;
        }
        if (!r.usage) {
          r.firstInput = p.usage.input_tokens;
          if (r.startup && (!r.prompt || !r.profile)) r.startup = 'ineligible';
        }
        r.responses.add(p.response_id);
        const fresh = p.usage.input_tokens - p.usage.cached_input_tokens;
        if (!r.compactions && r.firstFresh.length < 5) r.firstFresh.push(fresh);
        r.recentFresh.push(fresh);
        if (r.recentFresh.length > 5) r.recentFresh.shift();
        r.sources.usage(p.usage);
        r.usage = p.turn_token_usage;
      }
      if (kind === 'task_complete') {
        active = undefined;
        if (r.bad || p.turn_id !== r.id || !r.usage) {
          excluded.invalid++;
          continue;
        }
        if (typeof p.last_agent_message !== 'string' || !p.last_agent_message.trim()) {
          excluded.noAnswer++;
          continue;
        }
        if (completed.has(r.id)) {
          excluded.duplicates++;
          continue;
        }
        completed.set(r.id, { ...r, usage: r.usage });
        const eligible = r.profile && !r.ambiguous && r.started <= at;
        if (
          eligible &&
          previous &&
          previous.ended <= r.started &&
          previous.profile === r.profile &&
          r.firstFresh.length === 5
        ) {
          crossTurn.pairs++;
          crossTurn.beforeFresh += previous.fresh;
          crossTurn.afterFresh += sumFresh(r.firstFresh);
        }
        if (r.compactions && !r.recentFresh.length) {
          crossTurn.terminalCuts++;
          if (eligible && r.atCut !== undefined)
            pending = { profile: r.profile, fresh: r.atCut, ended: at };
        }
      }
    }
    if (active) excluded.partial++;
  }
  const rows = [...completed.values()].sort((a, b) => a.started - b.started);
  return {
    start: new Date(start).toISOString(),
    endExclusive: new Date(end).toISOString(),
    excluded,
    delivered: stats(rows),
    ...(prior ? { startup: startupCosts(rows) } : {}),
    crossTurn,
    sources: summarizeSources(rows),
    sessionRecovery: sessionRecovery(rows),
    reinjection: summarizeReinjection(rows),
    sameInitialRequest: cohorts(rows),
  };
}

/** Keep sample size and exclusions alongside the deltas. No pairs means unknown. */
export function recoverySummary(report: ReturnType<typeof completedTasks>) {
  const { start, endExclusive, excluded, delivered, sessionRecovery: paired, sources } = report;
  const { tasks, sessions, compactions } = delivered;
  const { before, firstAfter, nextFour } = sources.recovery;
  return {
    start,
    endExclusive,
    excluded,
    tasks,
    sessions,
    compactions,
    unpaired: compactions - paired.all.pairs,
    crossTurn: report.crossTurn,
    firstFiveAfterCompaction: sources.firstFiveAfterCompaction,
    paired: paired.sessions ? paired : null,
    freshPerCallP50: {
      before: before.medianFresh,
      firstAfter: firstAfter.medianFresh,
      nextFour: nextFour.medianFresh,
    },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  const baselinePath = args.find((arg) => arg.startsWith('--startup='))?.slice('--startup='.length);
  if (
    baselinePath !== undefined &&
    (!baselinePath || args.includes('--recovery') || args.includes('--reinjection'))
  )
    throw Error('Use --startup=PATH with a previous manual and no other report flags');
  const [cutoff, hours = '168'] = args.filter(
    (arg) => arg !== '--recovery' && arg !== '--reinjection' && !arg.startsWith('--startup='),
  );
  if (cutoff && !/(Z|[+-]\d\d:\d\d)$/.test(cutoff)) throw Error('Include UTC offset or Z');
  const end = cutoff ? Date.parse(cutoff) : Date.now(),
    start = end - Number(hours) * 3600000;
  const manual = existsSync('AGENTS.md') ? readFileSync('AGENTS.md', 'utf8') : undefined;
  const report = completedTasks(
    recentRollouts(start),
    process.cwd(),
    start,
    end,
    manual,
    baselinePath ? readFileSync(baselinePath, 'utf8') : undefined,
  );
  const result = report.startup
    ? {
        start: report.start,
        endExclusive: report.endExclusive,
        excluded: report.excluded,
        startup: report.startup,
      }
    : args.includes('--recovery')
      ? recoverySummary(report)
      : report;
  console.log(
    JSON.stringify(
      args.includes('--reinjection')
        ? {
            ...(args.includes('--recovery')
              ? result
              : {
                  start: report.start,
                  endExclusive: report.endExclusive,
                  excluded: report.excluded,
                  compactions: report.delivered.compactions,
                }),
            reinjection: report.reinjection,
          }
        : result,
    ),
  );
}
