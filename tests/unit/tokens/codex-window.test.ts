import test from 'node:test';
import assert from 'node:assert/strict';
import { codexWindow, includeRollout } from '../../../src/tokens/codex-window.js';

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
