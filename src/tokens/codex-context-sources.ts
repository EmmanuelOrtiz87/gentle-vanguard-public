import { createHash } from 'node:crypto';
import { reinjectionTracker } from './codex-reinjection.js';
import {
  boundedOptions,
  classifyToolHint,
  hasRecoveryPage,
  hasSourceLines,
} from './codex-tool-costs.js';
import type { Usage } from './codex-window.js';
import { percentile } from './token-efficiency-report.js';

type Item = {
  type?: string;
  role?: string;
  name?: string;
  call_id?: string;
  input?: unknown;
  arguments?: unknown;
  content?: unknown;
  output?: unknown;
};

function textBytes(value: unknown) {
  if (typeof value === 'string') return Buffer.byteLength(value);
  if (!Array.isArray(value)) return 0;
  return value.reduce<number>(
    (n, p) => n + (typeof p?.text === 'string' ? Buffer.byteLength(p.text) : 0),
    0,
  );
}
function sample(
  u: Usage,
  developer: boolean,
  read: boolean,
  readBytes: number,
  around: boolean,
  budget: boolean,
) {
  return {
    input: u.input_tokens,
    cached: u.cached_input_tokens,
    fresh: u.input_tokens - u.cached_input_tokens,
    output: u.output_tokens,
    withDeveloper: Number(developer),
    withReadHint: Number(read),
    readBytes,
    withAroundHint: Number(around),
    withBudgetHint: Number(budget),
  };
}
type Sample = ReturnType<typeof sample>;

// Compare complete windows within one delivered turn and profile only.
// Keep the first input separate from the next four to expose cache recovery.
function recoveryTracker() {
  const pairs: { before: Sample[]; after: Sample[] }[] = [];
  let recent: Sample[] = [],
    before: Sample[] | undefined;
  return {
    pairs,
    reset(compacted: boolean) {
      before = compacted && recent.length === 5 ? recent : undefined;
      recent = [];
    },
    push(point: Sample) {
      recent.push(point);
      if (recent.length > 5) recent.shift();
      if (before && recent.length === 5) {
        pairs.push({ before, after: recent.slice() });
        before = undefined;
      }
    },
  };
}

function totals(samples: Sample[]) {
  const total = {
    input: 0,
    cached: 0,
    fresh: 0,
    output: 0,
    withDeveloper: 0,
    withReadHint: 0,
    readBytes: 0,
    withAroundHint: 0,
    withBudgetHint: 0,
  };
  for (const point of samples)
    for (const key of Object.keys(total) as (keyof Sample)[]) total[key] += point[key];
  return {
    calls: samples.length,
    ...total,
    meanFresh: samples.length ? total.fresh / samples.length : null,
    medianFresh: samples.length
      ? percentile(
          samples.map((s) => s.fresh),
          50,
        )
      : null,
  };
}

function counts() {
  return { calls: 0, fresh: 0, transitions: 0, inputDelta: 0, withDeveloper: 0 };
}

// Response items are a text inventory, not a tokenizer. A tool result can be
// followed by other messages before the next model input. Label association only.
export function contextSources() {
  const reinjection = reinjectionTracker();
  const recovery = recoveryTracker();
  const bytes = { user: 0, developer: 0, assistant: 0, toolInput: 0, toolOutput: 0 };
  // Compare completed reads only across adjacent segments of this turn and profile.
  const rereads = {
    showOutputs: 0,
    aroundOutputs: 0,
    budgetOutputs: 0,
    readHints: 0,
    withRepeatedPathHint: 0,
    repeatedInputs: 0,
    identicalResults: 0,
    identicalBytes: 0,
  };
  let previous = new Set<string>(),
    current = new Set<string>(),
    remaining = 0;
  const reads = new Map<
    string,
    {
      key: string;
      paths: string[];
      around: boolean;
      budget: boolean;
      options?: ReturnType<typeof boundedOptions>;
    }
  >();
  let readBytes = 0,
    recoveryPage = false,
    recoveryAttempt = false,
    around = false,
    budget = false;
  const fingerprint = (value: string) => createHash('sha256').update(value).digest('hex');
  const hints = new Map<string, string>(),
    pending = new Set<string>();
  const groups = new Map<string, ReturnType<typeof counts>>();
  let prior: number | undefined,
    boundary = 'first',
    developer = false;
  return {
    bytes,
    groups,
    recovery,
    reinjection,
    rereads,
    item(p: Item) {
      reinjection.item(p);
      if (p.type === 'message') {
        if (p.role === 'developer') developer = true;
        if (p.role === 'assistant' || p.role === 'user' || p.role === 'developer')
          bytes[p.role] += textBytes(p.content);
      } else if (p.type === 'function_call' || p.type === 'custom_tool_call') {
        const input = p.type === 'function_call' ? p.arguments : p.input;
        bytes.toolInput += textBytes(input);
        if (p.call_id && typeof p.name === 'string' && typeof input === 'string') {
          const label = classifyToolHint(p.name, input);
          hints.set(p.call_id, label);
          if (label === 'execWithRead' || label === 'execWithExcerpt') {
            // A path can be mentioned without being read. Retain digests only.
            const paths =
              input
                .replaceAll('\\', '/')
                .match(
                  /\b(?:src|tests|apps|rules|config|docs)\/[\w./-]+\.(?:[cm]?[jt]sx?|md|json|ya?ml|css|html)\b/g,
                ) ?? [];
            reads.set(p.call_id, {
              options: label === 'execWithExcerpt' ? boundedOptions(input) : undefined,
              key: fingerprint(input),
              paths: paths.map(fingerprint),
              budget:
                label === 'execWithExcerpt' && /--source-bytes(?:=|\s+)[1-9]\d*\b/.test(input),
              around:
                label === 'execWithExcerpt' &&
                /--show\b/.test(input) &&
                /--around(?:=|\s+)\d+\b/.test(input),
            });
          }
        }
      } else if (p.type === 'function_call_output' || p.type === 'custom_tool_call_output') {
        bytes.toolOutput += textBytes(p.output);
        pending.add((p.call_id && hints.get(p.call_id)) || 'unmatchedTool');
        if (p.call_id) {
          const read = reads.get(p.call_id);
          const size = textBytes(p.output);
          if (read && size) {
            readBytes += size;
            around ||= read.around;
            budget ||= read.budget;
            const { key, paths } = read;
            const result = key + fingerprint(JSON.stringify(p.output));
            if (remaining) {
              rereads.readHints++;
              const marked = !!read.options?.recover && hasRecoveryPage(p.output);
              recoveryPage ||= marked;
              recoveryAttempt ||= !!read.options?.recover;
              if (read.options && (read.options.recover ? marked : hasSourceLines(p.output))) {
                if (read.options.show) rereads.showOutputs++;
                if (read.options.around) rereads.aroundOutputs++;
                if (read.options.budget) rereads.budgetOutputs++;
              }
              if (paths.some((path) => previous.has('path:' + path)))
                rereads.withRepeatedPathHint++;
              if (previous.has(key)) rereads.repeatedInputs++;
              if (previous.has(result)) {
                rereads.identicalResults++;
                rereads.identicalBytes += size;
              }
            }
            for (const path of paths) current.add('path:' + path);
            current.add(key);
            current.add(result);
          }
          reads.delete(p.call_id);
          hints.delete(p.call_id);
        }
      }
    },
    reset(reason: 'compacted' | 'profileChange', history?: unknown, expectedManual?: string) {
      reinjection.reset(reason === 'compacted', history, expectedManual);
      previous = reason === 'compacted' ? current : new Set();
      current = new Set();
      remaining = reason === 'compacted' ? 5 : 0;
      reads.clear();
      recoveryPage = recoveryAttempt = false;
      budget = false;
      readBytes = 0;
      around = false;
      hints.clear();
      recovery.reset(reason === 'compacted');
      prior = undefined;
      boundary = reason;
      pending.clear();
      developer = false;
    },
    usage(u: Usage) {
      reinjection.usage(u, readBytes > 0, recoveryAttempt, recoveryPage);
      recoveryPage = recoveryAttempt = false;
      if (remaining) remaining--;
      recovery.push(
        sample(
          u,
          developer,
          pending.has('execWithRead') || pending.has('execWithExcerpt'),
          readBytes,
          around,
          budget,
        ),
      );
      readBytes = 0;
      around = false;
      const label =
        prior === undefined
          ? boundary
          : pending.size > 1
            ? 'mixedTools'
            : (pending.values().next().value ?? 'noTool');
      const row = groups.get(label) ?? counts();
      row.calls++;
      row.fresh += u.input_tokens - u.cached_input_tokens;
      if (developer) row.withDeveloper++;
      if (prior !== undefined) {
        row.transitions++;
        row.inputDelta += u.input_tokens - prior;
      }
      groups.set(label, row);
      prior = u.input_tokens;
      budget = false;
      pending.clear();
      developer = false;
    },
  };
}

type Pair = ReturnType<typeof recoveryTracker>['pairs'][number];

// Count one chronological pair per independent session as a sensitivity check.
// Positive deltas mean more input after compaction. Never infer billing or causality.
function pairedDeltas(pairs: Pair[]) {
  const before = totals(pairs.flatMap((p) => p.before));
  const after = totals(pairs.flatMap((p) => p.after));
  const firstFresh = pairs.reduce((n, p) => n + p.after[0].fresh, 0);
  const lastBeforeFresh = pairs.reduce((n, p) => n + p.before[4].fresh, 0);
  const differences = pairs.map((p) => {
    const a = totals(p.before),
      b = totals(p.after);
    return { input: b.input - a.input, fresh: b.fresh - a.fresh };
  });
  const range = (key: 'input' | 'fresh') => {
    const values = differences.map((d) => d[key]);
    return values.length
      ? { min: percentile(values, 0), p50: percentile(values, 50), max: percentile(values, 100) }
      : null;
  };
  return {
    pairs: pairs.length,
    beforeInput: before.input,
    afterInput: after.input,
    inputDelta: after.input - before.input,
    cachedDelta: after.cached - before.cached,
    beforeFresh: before.fresh,
    afterFresh: after.fresh,
    freshSavingsPct: before.fresh ? (100 * (before.fresh - after.fresh)) / before.fresh : null,
    firstFreshDelta: firstFresh - lastBeforeFresh,
    remainingFourFreshDelta: after.fresh - firstFresh - (before.fresh - lastBeforeFresh),
    freshDelta: after.fresh - before.fresh,
    inputDeltaRange: range('input'),
    freshDeltaRange: range('fresh'),
    lowerInput: differences.filter((d) => d.input < 0).length,
    lowerFresh: differences.filter((d) => d.fresh < 0).length,
    withAroundAfter: pairs.filter((p) => p.after.some((s) => s.withAroundHint)).length,
    withBudgetAfter: pairs.filter((p) => p.after.some((s) => s.withBudgetHint)).length,
    readBytesAfter: after.readBytes,
  };
}

export function sessionRecovery(
  rows: { session: string; sources: ReturnType<typeof contextSources> }[],
) {
  const sessions = new Map<string, Pair[]>();
  for (const row of rows) {
    const pairs = row.sources.recovery.pairs;
    if (!pairs.length) continue;
    const group = sessions.get(row.session) ?? [];
    group.push(...pairs);
    sessions.set(row.session, group);
  }
  const groups = [...sessions.values()];
  return {
    sessions: groups.length,
    firstPerSession: pairedDeltas(groups.map((g) => g[0])),
    all: pairedDeltas(groups.flat()),
    sessionsWithAroundAfter: groups.filter((g) =>
      g.some((p) => p.after.some((s) => s.withAroundHint)),
    ).length,
    sessionsWithBudgetAfter: groups.filter((g) =>
      g.some((p) => p.after.some((s) => s.withBudgetHint)),
    ).length,
  };
}

export function summarizeSources(rows: { sources: ReturnType<typeof contextSources> }[]) {
  const { bytes, groups, rereads } = contextSources();
  for (const { sources } of rows) {
    for (const key of Object.keys(rereads) as (keyof typeof rereads)[])
      rereads[key] += sources.rereads[key];
    for (const key of Object.keys(bytes) as (keyof typeof bytes)[])
      bytes[key] += sources.bytes[key];
    for (const [label, part] of sources.groups) {
      const row = groups.get(label) ?? counts();
      for (const key of Object.keys(row) as (keyof typeof row)[]) row[key] += part[key];
      groups.set(label, row);
    }
  }
  const byPrecedingResult = Object.fromEntries(
    [...groups]
      .sort((a, b) => b[1].fresh - a[1].fresh)
      .map(([name, r]) => [
        name,
        {
          calls: r.calls,
          fresh: r.fresh,
          withDeveloper: r.withDeveloper,
          meanInputDelta: r.transitions ? r.inputDelta / r.transitions : null,
        },
      ]),
  );
  const pairs = rows.flatMap((r) => r.sources.recovery.pairs);
  const recovery = {
    pairs: pairs.length,
    higherFreshAfter: pairs.filter(
      (p) => p.after.reduce((n, s) => n + s.fresh, 0) > p.before.reduce((n, s) => n + s.fresh, 0),
    ).length,
    before: totals(pairs.flatMap((p) => p.before)),
    firstAfter: totals(pairs.map((p) => p.after[0])),
    nextFour: totals(pairs.flatMap((p) => p.after.slice(1))),
  };
  return { bytes, byPrecedingResult, recovery, firstFiveAfterCompaction: rereads };
}
