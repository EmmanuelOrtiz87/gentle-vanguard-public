/** Local delivery accounting. No messages, session identifiers or fingerprints in the report. */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { summarizeReinjection } from './codex-reinjection.js';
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
  };
}
type Task = ReturnType<typeof task>;
type Delivery = Task & { usage: Usage };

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
) {
  const expectedManual = manual?.replaceAll('\r\n', '\n').trim();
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
    let pending: { profile: string; fresh: number; ended: number } | undefined;
    let previous: typeof pending;
    for (const line of lines) {
      if (!line) continue;
      let event;
      try {
        event = JSON.parse(line);
      } catch {
        excluded.malformed++;
        pending = undefined;
        if (active) active.bad = true;
        continue;
      }
      const at = Date.parse(event?.timestamp);
      if (!Number.isFinite(at)) {
        pending = undefined;
        if (active) active.bad = true;
        continue;
      }
      if (at < start || at >= end) continue;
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
        if (!r.usage) r.firstInput = p.usage.input_tokens;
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
  const [cutoff, hours = '168'] = args.filter(
    (arg) => arg !== '--recovery' && arg !== '--reinjection',
  );
  if (cutoff && !/(Z|[+-]\d\d:\d\d)$/.test(cutoff)) throw Error('Include UTC offset or Z');
  const end = cutoff ? Date.parse(cutoff) : Date.now(),
    start = end - Number(hours) * 3600000;
  const manual = existsSync('AGENTS.md') ? readFileSync('AGENTS.md', 'utf8') : undefined;
  const report = completedTasks(recentRollouts(start), process.cwd(), start, end, manual);
  const result = args.includes('--recovery') ? recoverySummary(report) : report;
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
