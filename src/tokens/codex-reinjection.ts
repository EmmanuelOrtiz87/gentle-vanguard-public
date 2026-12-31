import type { Usage } from './codex-window.js';

// Replacement history is a snapshot, not a tokenizer or a trace of cache misses.
// Never serialize messages, arbitrary field names, tool definitions or ciphertext.
function inventory() {
  return {
    agents: 0,
    environment: 0,
    user: 0,
    developer: 0,
    skills: 0,
    toolCatalog: 0,
    additionalToolsJson: 0,
    opaqueCompactions: 0,
    toolResults: 0,
    otherItems: 0,
    laterDeveloper: 0,
    laterUser: 0,
    laterSessionStatus: 0,
  };
}
type Inventory = ReturnType<typeof inventory>;
function toolBytes() {
  return { functions: 0, clock: 0, collaboration: 0, mcp__cua_repl: 0, other: 0, framing: 0 };
}
type ToolBytes = ReturnType<typeof toolBytes>;

// Only fixed host names may leave the analyzer. Separators and brackets belong to the array.
function measureTools(bytes: ToolBytes, tools: unknown[]) {
  let total = 2 + Math.max(0, tools.length - 1);
  bytes.framing += total;
  for (const tool of tools) {
    const name = tool && typeof tool === 'object' && 'name' in tool ? tool.name : undefined;
    const key =
      name === 'functions' ||
      name === 'clock' ||
      name === 'collaboration' ||
      name === 'mcp__cua_repl'
        ? name
        : 'other';
    const size = Buffer.byteLength(JSON.stringify(tool) ?? 'null');
    bytes[key] += size;
    total += size;
  }
  return total;
}
type Entry = {
  type?: unknown;
  role?: unknown;
  content?: unknown;
  tools?: unknown;
  output?: unknown;
};

function inspect(row: Inventory, entry: Entry, later = false) {
  if (entry.type === 'message' && Array.isArray(entry.content)) {
    for (const part of entry.content) {
      if (typeof part?.text !== 'string') {
        row.otherItems++;
        continue;
      }
      const text: string = part.text;
      const n = Buffer.byteLength(text);
      if (later) {
        if (entry.role === 'developer') {
          if (text.startsWith('<command_sessions>')) row.laterSessionStatus += n;
          else row.laterDeveloper += n;
        } else if (entry.role === 'user') row.laterUser += n;
      } else if (entry.role === 'user') {
        if (text.startsWith('# AGENTS.md instructions for ')) row.agents += n;
        else if (text.startsWith('<environment_context>')) row.environment += n;
        else row.user += n;
      } else if (entry.role === 'developer') {
        if (text.startsWith('<skills_instructions>')) row.skills += n;
        else if (text.startsWith('<tools>')) row.toolCatalog += n;
        else row.developer += n;
      } else row.otherItems++;
    }
  } else if (!later) {
    if (entry.type === 'compaction') row.opaqueCompactions++;
    else if (entry.type === 'function_call_output' && typeof entry.output === 'string')
      row.toolResults += Buffer.byteLength(entry.output);
    else row.otherItems++;
  }
}

type Manual = 'current' | 'different' | 'unknown';
type Snapshot = { history: boolean; inventory: Inventory; manual: Manual; toolBytes: ToolBytes };

// A session can retain an old manual long after the workspace has changed.
// Compare a single unambiguous wrapper. Never keep a body or digest in the report.
export function manualVersion(history: unknown[], expected?: string): Manual {
  if (!expected) return 'unknown';
  let match: Manual = 'unknown',
    seen = false;
  for (const item of history) {
    const entry = item as Entry | null;
    if (entry?.type !== 'message' || entry.role !== 'user' || !Array.isArray(entry.content))
      continue;
    for (const part of entry.content) {
      const text = part?.text;
      if (typeof text !== 'string' || !text.startsWith('# AGENTS.md instructions for ')) continue;
      if (seen) return 'unknown';
      seen = true;
      const body = text.match(
        /^# AGENTS\.md instructions for [^\r\n]+\s*<INSTRUCTIONS>([\s\S]*?)<\/INSTRUCTIONS>\s*$/,
      )?.[1];
      if (body?.trim())
        match = body.replaceAll('\r\n', '\n').trim() === expected ? 'current' : 'different';
    }
  }
  return match;
}

export function reinjectionTracker() {
  const calls: (Snapshot & {
    fresh: number;
    cached: number;
    window: ReturnType<typeof recoveryWindow>;
  })[] = [];
  let window: ReturnType<typeof recoveryWindow> | undefined;
  let pending: Snapshot | undefined;
  return {
    calls,
    reset(compacted: boolean, history?: unknown, expected?: string) {
      window = compacted ? recoveryWindow() : undefined;
      pending = compacted
        ? {
            history: Array.isArray(history),
            inventory: inventory(),
            toolBytes: toolBytes(),
            manual: Array.isArray(history) ? manualVersion(history, expected) : 'unknown',
          }
        : undefined;
      if (pending && Array.isArray(history))
        for (const item of history) {
          if (item?.type === 'additional_tools' && Array.isArray(item.tools))
            pending.inventory.additionalToolsJson += measureTools(pending.toolBytes, item.tools);
          else inspect(pending.inventory, item ?? {});
        }
    },
    item(entry: Entry) {
      if (
        pending &&
        window &&
        entry.type === 'message' &&
        entry.role === 'developer' &&
        Array.isArray(entry.content) &&
        entry.content.some(
          (part) =>
            typeof part?.text === 'string' && part.text.includes('GV-recover/1 Si falta código,'),
        )
      )
        window.hint = true;
      if (
        pending &&
        entry.type === 'message' &&
        (entry.role === 'developer' || entry.role === 'user')
      )
        inspect(pending.inventory, entry, true);
    },
    usage(u: Usage, read = false, attempted = false, marked = false) {
      if (!window || window.count >= 5) return;
      window.count++;
      window.fresh += u.input_tokens - u.cached_input_tokens;
      window.read ||= read;
      window.attempted ||= attempted;
      window.marked ||= marked;
      if (!pending) return;
      calls.push({
        ...pending,
        window,
        fresh: u.input_tokens - u.cached_input_tokens,
        cached: u.cached_input_tokens,
      });
      pending = undefined;
    },
  };
}

function recoveryWindow() {
  return { count: 0, fresh: 0, read: false, attempted: false, marked: false, hint: false };
}

type Delivery = {
  session: string;
  profile: string;
  prompt: string;
  followups: number;
  ambiguous: boolean;
  sources: { reinjection: ReturnType<typeof reinjectionTracker> };
};

// Rows arrive chronologically. Exclude sessions that cross groups anywhere in the window.
function matchedRequests(rows: Delivery[]) {
  const versions = new Map<string, Manual>();
  for (const row of rows) {
    for (const { manual } of row.sources.reinjection.calls) {
      const previous = versions.get(row.session);
      versions.set(row.session, previous && previous !== manual ? 'unknown' : manual);
    }
  }
  const groups = new Map<
    string,
    { current: Map<string, number>; different: Map<string, number> }
  >();
  for (const row of rows) {
    const manual = versions.get(row.session);
    const first = row.sources.reinjection.calls[0];
    if (!first || !manual || manual === 'unknown') continue;
    if (!row.profile || !row.prompt || row.ambiguous || row.followups) continue;
    const key = row.profile + '/' + row.prompt;
    const group = groups.get(key) ?? { current: new Map(), different: new Map() };
    if (!group[manual].has(row.session)) group[manual].set(row.session, first.fresh);
    groups.set(key, group);
  }
  const mean = (values: Map<string, number>) =>
    [...values.values()].reduce((sum, n) => sum + n, 0) / values.size;
  return [...groups.values()]
    .filter(({ current, different }) => current.size && different.size)
    .map(({ current, different }) => ({
      currentSessions: current.size,
      differentSessions: different.size,
      currentMeanFresh: mean(current),
      differentMeanFresh: mean(different),
      freshDelta: mean(current) - mean(different),
    }));
}

// Compare the first eligible five-call window per session, excluding crossovers.
// A matching tool result is required before counting use. Absence of a match is not a saving.
function recoveryReads(rows: Delivery[]) {
  const windows = rows.flatMap((row) =>
    row.sources.reinjection.calls.map((call) => ({
      row,
      manual: call.manual,
      ...call.window,
    })),
  );
  type Window = (typeof windows)[number];
  const sessions = (items: Window[]) => new Set(items.map((w) => w.row.session));
  const used = windows.filter((w) => w.marked);
  const hinted = windows.filter((w) => w.hint);
  const attempted = sessions(windows.filter((w) => w.attempted));
  const first = new Map<string, Window>();
  for (const w of windows) {
    const r = w.row;
    if (
      w.count !== 5 ||
      !w.hint ||
      !w.read ||
      w.manual !== 'current' ||
      !r.profile ||
      !r.prompt ||
      r.followups ||
      r.ambiguous ||
      first.has(r.session)
    )
      continue;
    if (attempted.has(r.session) && !w.marked) continue;
    first.set(r.session, w);
  }
  const groups = new Map<string, { baseline: number[]; recovered: number[] }>();
  for (const w of first.values()) {
    const key = w.row.profile + '/' + w.row.prompt;
    const group = groups.get(key) ?? { baseline: [], recovered: [] };
    (w.marked ? group.recovered : group.baseline).push(w.fresh);
    groups.set(key, group);
  }
  const mean = (values: number[]) => values.reduce((a, b) => a + b, 0) / values.length;
  const comparisons = [...groups.values()]
    .filter((g) => g.baseline.length && g.recovered.length)
    .map(({ baseline, recovered }) => ({
      baselineSessions: baseline.length,
      recoveredSessions: recovered.length,
      baselineMeanFresh: mean(baseline),
      recoveredMeanFresh: mean(recovered),
      freshSaved: mean(baseline) - mean(recovered),
    }));
  return {
    sessions: sessions(windows).size,
    sessionsWithHint: sessions(hinted).size,
    eligibleBaselineSessions: [...first.values()].filter((w) => !w.marked).length,
    eligibleRecoveredSessions: [...first.values()].filter((w) => w.marked).length,
    sessionsWithPage: sessions(used).size,
    sessionsWithHintAndPage: sessions(used.filter((w) => w.hint)).size,
    windowsWithPage: used.length,
    matchedRequests: comparisons,
  };
}

export function summarizeReinjection(rows: Delivery[]) {
  const calls = rows.flatMap((r) => r.sources.reinjection.calls);
  const additionalToolBytes = toolBytes();
  const totals = inventory(),
    present = inventory();
  for (const call of calls) {
    for (const key of Object.keys(additionalToolBytes) as (keyof ToolBytes)[])
      additionalToolBytes[key] += call.toolBytes[key];
    for (const key of Object.keys(totals) as (keyof Inventory)[]) {
      totals[key] += call.inventory[key];
      if (call.inventory[key] > 0) present[key]++;
    }
  }
  const { otherItems, opaqueCompactions, ...bytes } = totals;
  const byManual = (manual: Manual) => {
    const first = new Map<string, number>();
    for (const row of rows) {
      const call = row.sources.reinjection.calls.find((c) => c.manual === manual);
      if (call && !first.has(row.session)) first.set(row.session, call.fresh);
    }
    return {
      calls: calls.filter((c) => c.manual === manual).length,
      sessions: first.size,
      meanFreshFirstPerSession: first.size
        ? [...first.values()].reduce((n, f) => n + f, 0) / first.size
        : null,
    };
  };
  return {
    manual: {
      current: byManual('current'),
      different: byManual('different'),
      unknown: byManual('unknown'),
      matchedRequests: matchedRequests(rows),
    },
    recoveryReads: recoveryReads(rows),
    sessions: new Set(rows.filter((r) => r.sources.reinjection.calls.length).map((r) => r.session))
      .size,
    calls: calls.length,
    withHistory: calls.filter((c) => c.history).length,
    fresh: calls.reduce((n, c) => n + c.fresh, 0),
    cached: calls.reduce((n, c) => n + c.cached, 0),
    present,
    additionalToolBytes,
    bytes,
    otherItems,
    opaqueCompactions,
  };
}
