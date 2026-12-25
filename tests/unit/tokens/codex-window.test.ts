import test from 'node:test';
import assert from 'node:assert/strict';
import {
  codexWindow,
  includeRollout,
  windowSummary,
  adoptionSummary,
  compareAdoption,
} from '../../../src/tokens/codex-window.js';

test('an open Windows rollout can have an old modification date', () => {
  assert.equal(includeRollout('rollout-day-active.jsonl', 1, 2, 'active'), true);
  assert.equal(includeRollout('rollout-day-inactive.jsonl', 1, 2, 'active'), false);
  assert.equal(includeRollout('rollout-day-other.jsonl', 2, 2), true);
  assert.equal(includeRollout('rollout-day-other.jsonl', 1, 2), false);
});

const meta = JSON.stringify({
  type: 'session_meta',
  payload: { id: 'private-session', thread_source: 'user', cwd: process.cwd() },
});
const turn = (effort: string) =>
  JSON.stringify({ type: 'turn_context', payload: { model: 'example', effort } });
const usage = (n: number) => ({
  input_tokens: n * 100,
  cached_input_tokens: n * 80,
  output_tokens: n * 10,
  reasoning_output_tokens: n * 3,
  total_tokens: n * 110,
});
const event = (ms: number, n: number) =>
  JSON.stringify({
    timestamp: new Date(ms),
    type: 'event_msg',
    payload: {
      type: 'token_count',
      info: { total_token_usage: usage(n), last_token_usage: usage(1), model_context_window: 256 },
    },
  });
const run = (...files: string[]) => codexWindow(files, process.cwd(), 1000, 4000);

const adoption = (files: string[], start = 1000, end = 4000) =>
  adoptionSummary(codexWindow(files, process.cwd(), start, end, false, false, false, true));

test('signed input growth stays within valid session, profile and compaction segments', () => {
  const compact = JSON.stringify({ type: 'compacted', timestamp: new Date(2000) });
  function call(ms: number, total: number, last: number) {
    const e = JSON.parse(event(ms, total));
    e.payload.info.last_token_usage = usage(last);
    return JSON.stringify(e);
  }
  const file = [
    meta,
    turn('medium'),
    call(1100, 3, 3),
    call(1200, 5, 2),
    event(1300, 5),
    compact,
    event(2200, 6),
    turn('high'),
    event(2300, 7),
    event(2400, 10),
    event(2500, 11),
  ].join('\n');
  const other = [meta.replace('private-session', 'other'), turn('high'), event(3000, 1)].join('\n');
  const r = adoption([file, other, file]);
  assert.equal(r.calls, 6);
  assert.equal(r.invalid, 1);
  assert.equal(r.transitions, 1);
  assert.equal(r.meanInputDelta, -100);
  assert.equal(r.compactionsPer1000, 1000 / 6);
  assert.equal(r.freshPerCall, 30);
  assert.equal(r.excerptHintPct, null);
});
test('distinguishes excerpt references from compatible output without exposing text', () => {
  const items = ['1:private-secret', '--lines 2,7', 'Error', '{"hits":[3],"next":null}'].flatMap(
    (text, i) =>
      [
        {
          type: 'custom_tool_call',
          call_id: String(i),
          name: 'exec',
          input: 'optimize:output --locate private' + (i < 3 ? ' --show' : ''),
        },
        { type: 'custom_tool_call_output', call_id: String(i), output: [{ type: 'text', text }] },
      ].map((payload) =>
        JSON.stringify({ type: 'response_item', timestamp: new Date(1200), payload }),
      ),
  );
  const file = [meta, ...items, event(1500, 1)].join('\n');
  const r = adoption([file, file]);
  assert.equal(r.readHints, 4);
  assert.equal(r.excerptHints, 4);
  assert.equal(r.matchingOutputs, 3);
  assert.equal(r.showHints, 3);
  assert.equal(r.showMatchingOutputs, 1);
  assert.equal(r.sessionsWithShowOutput, 1);
  assert.deepEqual(r.boundedOutputs, { show: 1, around: 0, budget: 0 });
  assert.equal(r.sessionsWithMatchingOutput, 1);
  assert.doesNotMatch(JSON.stringify(r), /private/);
});
test('bounded readings require source lines and ignore patch or test mentions', () => {
  const cmd = 'optimize:output --locate term --show --around 2 --source-bytes 512';
  const rows = [cmd, cmd, cmd, 'apply_patch ' + cmd, 'node --test ' + cmd].flatMap((input, i) =>
    [
      { type: 'custom_tool_call', name: 'exec', input, call_id: String(i) },
      {
        type: 'custom_tool_call_output',
        call_id: String(i),
        output: ['0 matches', '{"lines":[]}', '{"lines":["1:private"]}', '1:patch', '1:test'][i],
      },
    ].map((payload) =>
      JSON.stringify({ type: 'response_item', timestamp: new Date(1200), payload }),
    ),
  );
  const r = adoption([[meta, ...rows, event(1500, 1)].join('\n')]);
  assert.deepEqual(r.boundedOutputs, { show: 1, around: 1, budget: 1 });
  assert.deepEqual(r.boundedSessions, r.boundedOutputs);
  assert.doesNotMatch(JSON.stringify(r), /private/);
});
test('comparison uses equal disjoint windows and preserves unknown rates', () => {
  const file = [meta, event(1200, 1), event(2500, 2), event(4200, 3), event(4600, 4)].join('\n');
  const before = adoption([file]),
    after = adoption([file], 4000, 7000);
  assert.equal(after.transitions, 1);
  assert.deepEqual(compareAdoption(before, after).delta, {
    freshPerCall: 0,
    meanInputDelta: 0,
    compactionsPer1000: 0,
    excerptHintPoints: null,
  });
  const empty = adoption([], 4000, 7000);
  assert.equal(compareAdoption(before, empty).delta.compactionsPer1000, null);
  assert.equal(empty.meanInputDelta, null);
  assert.throws(() => compareAdoption(before, before));
  assert.throws(() => compareAdoption(before, adoption([], 4000, 9000)));
});

test('source excerpts have a distinct hint without absorbing other line flags', () => {
  const file = [
    meta,
    ...[
      'node --import tsx src/compression/output-compression.ts --file a --locate foo',
      'npm run optimize:output -- --file a --lines 2:5',
      'rg --lines x',
    ].map((input, i) =>
      JSON.stringify({
        timestamp: new Date(1100 + i),
        type: 'response_item',
        payload: { type: 'custom_tool_call', name: 'exec', input, call_id: String(i) },
      }),
    ),
  ].join('\n');
  const { tools } = codexWindow([file], process.cwd(), 1000, 4000, false, false, true);
  assert.equal(tools?.byHint.execWithExcerpt.calls, 2);
  assert.equal(tools?.byHint.execWithRead.calls, 1);
});

test('tool hints separate changed results, polls and turn boundaries without exporting content', () => {
  const item = (payload: object) =>
    JSON.stringify({ type: 'response_item', timestamp: new Date(1500), payload });
  const ctx = (turn_id: string) => JSON.stringify({ type: 'turn_context', payload: { turn_id } });
  const pair = (call_id: string, text: string) => [
    item({ type: 'custom_tool_call', name: 'exec', input: 'Get-Content private', call_id }),
    item({ type: 'custom_tool_call_output', output: [{ type: 'text', text }], call_id }),
  ];
  const file = [
    meta,
    ctx('private-a'),
    ...pair('1', 'á'),
    ...pair('2', 'á'),
    ...pair('3', 'b'),
    ctx('private-b'),
    ...pair('4', 'á'),
    item({ type: 'function_call', call_id: '5', name: 'wait', arguments: 'private' }),
    item({ type: 'function_call_output', call_id: '5', output: 'ok' }),
    item({ type: 'function_call', call_id: '6', name: 'private', arguments: 'private' }),
    item({ type: 'function_call_output', call_id: '6', output: [{ type: 'image' }] }),
    event(2000, 1),
  ].join('\n');
  const report = codexWindow([file, file], process.cwd(), 1000, 4000, false, false, true);
  const short = windowSummary(report);
  assert.deepEqual(short.total, run(file, file).total);
  assert.ok(!('daily' in short) && !('profiles' in short));
  assert.equal(short.duplicates, 1);
  assert.ok(short.tools);
  assert.deepEqual(short.tools.byHint.execWithRead, {
    calls: 4,
    repeatedInputs: 2,
    textResults: 4,
    textBytes: 7,
    maxBytes: 2,
    identicalResults: 1,
    identicalBytes: 2,
  });
  assert.equal(short.tools.byHint.poll.textBytes, 2);
  assert.equal(short.tools.byHint.other.textResults, 0);
  assert.doesNotMatch(JSON.stringify(short), /private/);
});

test('economy reconciles accepted calls and does not leak turn IDs or inherit closed turns', () => {
  const context = JSON.stringify({ type: 'turn_context', payload: { turn_id: 'private-turn' } });
  const done = JSON.stringify({
    type: 'event_msg',
    timestamp: new Date(2000),
    payload: { type: 'task_complete', turn_id: 'private-turn' },
  });
  const file = [meta, context, event(1000, 1), event(1200, 1), done, event(2500, 2)].join('\n');
  const { economy, ...base } = codexWindow([file, file], process.cwd(), 1000, 4000, false, true);
  assert.deepEqual(base, run(file, file));
  assert.ok(economy);
  assert.deepEqual(economy.turns.topByFresh, [{ calls: 1, fresh: 20, cached: 80, output: 10 }]);
  assert.deepEqual(economy.unassigned, economy.turns.topByFresh[0]);
  assert.equal(economy.byRole.orchestrator.fresh, base.total.fresh);
  assert.doesNotMatch(JSON.stringify(economy), /private/);
});

test('weekly quota excludes other buckets, declines and reset boundaries, never bills credits', () => {
  const sample = (ms: number, used: number, reset: number, id = 'codex') =>
    JSON.stringify({
      type: 'event_msg',
      timestamp: new Date(ms),
      payload: {
        type: 'token_count',
        rate_limits: {
          limit_id: id,
          credits: { balance: 'private' },
          secondary: { used_percent: used, resets_at: reset, window_minutes: 10080 },
        },
      },
    });
  const file = [
    meta,
    sample(1100, 10, 2),
    sample(1200, 60, 2, 'other'),
    sample(1500, 13, 2),
    sample(2200, 5, 3),
    sample(2400, 4, 3),
    sample(3500, 30, 4),
  ].join('\n');
  const { economy } = codexWindow([file], process.cwd(), 1000, 4000, false, true);
  assert.ok(economy);
  assert.deepEqual(
    economy.sharedWeeklyQuota.map((q) => q.changePoints),
    [3, null, null],
  );
  assert.equal(economy.billedCredits, null);
  const overlap = [
    meta,
    sample(1100, 10, 5),
    sample(1200, 11, 6),
    sample(1400, 13, 6),
    sample(1500, 15, 5),
  ].join('\n');
  assert.deepEqual(
    codexWindow([overlap], process.cwd(), 1000, 4000, false, true).economy?.sharedWeeklyQuota.map(
      (q) => q.changePoints,
    ),
    [null, null],
  );
  assert.doesNotMatch(JSON.stringify(economy), /private/);
});

test('reports observed delegated profiles separately on demand, without double counting', () => {
  const child = JSON.stringify({
    type: 'session_meta',
    payload: { id: 'private-child', thread_source: 'subagent', cwd: process.cwd() },
  });
  const done = JSON.stringify({
    timestamp: new Date(2500),
    type: 'event_msg',
    payload: { type: 'task_complete', duration_ms: 950, last_agent_message: 'private-output' },
  });
  const file = [child, turn('medium'), event(1000, 1), done].join('\n');
  const parent = [meta, turn('medium'), event(1000, 1), turn('high'), event(1500, 2)].join('\n');
  const files = [file, parent, file, file.replace(JSON.stringify(process.cwd()), '"elsewhere"')];
  const base = run(...files);
  assert.ok(!('delegation' in base));
  const result = codexWindow(files, process.cwd(), 1000, 4000, true);
  assert.deepEqual(result.total, base.total);
  assert.deepEqual(result.delegation, [
    {
      role: 'orchestrator',
      profile: 'example high',
      calls: 1,
      sessions: 1,
      completed: 0,
      medianDurationMs: null,
    },
    {
      role: 'orchestrator',
      profile: 'example medium',
      calls: 1,
      sessions: 1,
      completed: 0,
      medianDurationMs: null,
    },
    {
      role: 'subagent',
      profile: 'example medium',
      calls: 1,
      sessions: 1,
      completed: 1,
      medianDurationMs: 950,
    },
  ]);
  assert.doesNotMatch(JSON.stringify(result), /private-/);
});

test('keeps pre-window baselines, excludes repeats, groups effort and respects exclusive end', () => {
  const result = run(
    [
      meta,
      turn('high'),
      event(0, 1),
      event(1000, 1),
      event(1500, 2),
      turn('medium'),
      event(2000, 3),
      event(4000, 4),
    ].join('\n'),
  );
  assert.equal(result.total.calls, 2);
  assert.equal(result.total.total, 220);
  assert.equal(result.total.unchanged, 1);
  assert.equal(result.total.fresh, 40);
  assert.equal(result.total.cachePct, 80);
  assert.equal(result.profiles['example medium'].reasoning, 3);
  assert.equal(result.profiles['example high'].calls, 1);
  assert.equal(result.total.invalid, 0);
});

test('separates compaction, timing and subagents, filters copies and other workspaces', () => {
  const file = [
    meta.replace('"cwd"', '"thread_source":"review","cwd"'),
    turn('high'),
    event(1000, 1),
    JSON.stringify({ type: 'compacted', timestamp: new Date(1250) }),
    JSON.stringify({
      type: 'event_msg',
      timestamp: new Date(2000),
      payload: {
        type: 'task_complete',
        time_to_first_token_ms: 2310,
        last_agent_message: 'private-output',
      },
    }),
  ].join('\n');
  const result = run(file, file, file.replace(JSON.stringify(process.cwd()), '"elsewhere"'));
  assert.equal(result.total.subagentCalls, 1);
  assert.equal(result.total.compactions, 1);
  assert.equal(result.total.p50FirstTokenMs, 2310);
  assert.equal(result.duplicates, 3);
  assert.doesNotMatch(JSON.stringify(result), /private-/);
});

test('unexplained jumps and resets remain visible, with no manufactured cache rate', () => {
  const result = run([meta, event(1000, 3), event(2000, 1), '{"type":"token_count"'].join('\n'));
  assert.equal(result.total.invalid, 2);
  assert.equal(result.malformed, 1);
  assert.equal(result.total.cachePct, null);
  assert.equal(result.total.p95Input, null);
  assert.throws(() => codexWindow([], process.cwd(), 42, 42));
});
