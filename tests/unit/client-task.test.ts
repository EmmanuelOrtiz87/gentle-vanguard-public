import { inspectMiniMax, normalizeCapture } from '../../src/integrations/minimax-capture.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  cliEvidence,
  desktopEvidence,
  miniPrompt,
} from '../../src/integrations/client-task-evidence.js';
import { parseTask } from '../../src/integrations/client-task.js';

const digest = (s: string) => createHash('sha256').update(s).digest('hex');
const marker = '1234567890abcdef';
const skill = 'abcdef1234567890';
const answer = skill + ' ' + marker;
const row = (host: string) => ({
  host,
  folder: '',
  prompt: '',
  skillHash: digest(host === 'minimax' ? 'Nexus' : skill),
  mcpHash: digest(marker),
});
const child = (events: unknown[]) => ({
  status: 0,
  error: null,
  signal: null,
  stderr: '',
  stdout: events.map((e) => JSON.stringify(e)).join('\n'),
});
test('one explicit opt-in per paid launch and no wildcard or unknown clients', () => {
  for (const args of [
    ['codex', '42'],
    ['copilot', '42', '--prepare'],
    ['*', '42', '--use-quota'],
    ['minimax', '42', '--use-quota'],
    ['codex', '-1', '--use-quota'],
  ])
    assert.throws(() => parseTask(args));
  assert.equal(parseTask(['codex', '42', '--use-quota']).id, 42);
});
test('Codex requires a completed MCP exchange in one thread and the isolated skill value', () => {
  const tool = {
    id: 'x',
    type: 'mcp_tool_call',
    server: 'engramlab',
    tool: 'mem_get_observation',
    arguments: { id: 42 },
  };
  const events = [
    { type: 'thread.started', thread_id: 'a' },
    { type: 'turn.started' },
    { type: 'item.started', item: tool },
    { type: 'item.completed', item: { ...tool, status: 'completed', result: { content: [] } } },
    { type: 'item.completed', item: { type: 'agent_message', text: answer } },
    { type: 'turn.completed' },
  ];
  const run = (e: unknown[]) => cliEvidence(row('codex'), 42, child(e)).verified;
  assert.ok(run(events));
  for (const i of [0, 1, 2, 3, 4, 5]) assert.ok(!run(events.filter((_, n) => n !== i)));
  assert.ok(!cliEvidence(row('codex'), 43, child(events)).verified);
  assert.ok(!cliEvidence(row('codex'), 42, { ...child(events), status: 1 }).verified);
  assert.ok(!run([...events, ...events]));
  assert.ok(!run(events.map((e, i) => (i === 3 ? { ...e, thread_id: 'other' } : e))));
  assert.ok(
    !run(
      events.map((e, i) =>
        i === 2 ? { ...e, item: { ...tool, arguments: { id: 42, project: 'other' } } } : e,
      ),
    ),
  );
});
test('Copilot checks both successful calls, IDs, session and final answer', () => {
  const events = [
    {
      type: 'tool.execution_start',
      data: { toolCallId: 's', toolName: 'skill', arguments: { skill: 'gv-lab' } },
    },
    { type: 'tool.execution_complete', data: { toolCallId: 's', success: true } },
    {
      type: 'tool.execution_start',
      data: { toolCallId: 'm', toolName: 'engramlab-mem_get_observation', arguments: { id: 42 } },
    },
    { type: 'tool.execution_complete', data: { toolCallId: 'm', success: true } },
    { type: 'assistant.message', data: { content: answer } },
    { type: 'result', sessionId: 'abc', exitCode: 0 },
  ];
  const run = (e: unknown[]) => cliEvidence(row('copilot'), 42, child(e)).verified;
  assert.ok(run(events));
  for (let i = 0; i < events.length; i++) assert.ok(!run(events.filter((_, n) => n !== i)));
  assert.ok(!run([{ ...events[0], sessionId: 'other' }, ...events.slice(1)]));
  assert.ok(!run([events[0], events[0], ...events.slice(1)]));
  assert.ok(!cliEvidence(row('copilot'), 43, child(events)).verified);
});
test('MiniMax accessible text must show the prompt, both operations and the exact answer once', () => {
  const lines = [
    miniPrompt(42),
    'Processed 14s',
    'Used plugin tools 1 times, Read 1 skills, Thought 4 time(s)',
    'Read skill engram-memory',
    'Used Engram / Mem get observation',
    'Nexus ' + marker,
  ];
  const verify = (a: string[]) => desktopEvidence(row('minimax'), 42, a.join('\n')).matched;
  assert.ok(verify(lines));
  for (let i = 0; i < lines.length; i++) assert.ok(!verify(lines.filter((_, n) => n !== i)));
  assert.ok(!verify([...lines, ...lines]));
  assert.ok(!verify([miniPrompt(43), ...lines.slice(1)]));
  assert.ok(!verify([...lines.slice(0, -1), 'Nexus ' + skill]));
});

test('native capture refuses unrelated and collapsed windows and keeps mirrored controls singular', () => {
  assert.equal(parseTask(['minimax', '42', '--capture']).mode, '--capture');
  assert.throws(() => parseTask(['copilot', '42', '--capture']));
  const lines = [
    miniPrompt(42),
    'Processed 22s',
    'Used plugin tools 1 times, Read 1 skills, Thought 4 time(s)',
    'Read skill engram-memory',
    'Read skill engram-memory',
    'Used Engram / Mem get observation',
    'Used Engram / Mem get observation',
    'Nexus ' + marker,
    'model=M3.1-Flash',
  ];
  assert.throws(() => normalizeCapture(lines.join('\n'), 43));
  assert.throws(() => normalizeCapture(lines.slice(0, 3).join('\n'), 42));
  const result = normalizeCapture(lines.join('\r\n'), 42);
  assert.equal(result.selectedModel, 'M3.1-Flash');
  assert.equal(desktopEvidence(row('minimax'), 42, result.text).matched, true);
  assert.equal(
    desktopEvidence(row('minimax'), 42, normalizeCapture([...lines, ...lines].join('\n'), 42).text)
      .matched,
    false,
  );
});

test('separates incomplete MiniMax reads from a completed task with the wrong answer', () => {
  const lines = [
    miniPrompt(42),
    'Processed 14s',
    'Used plugin tools 1 times, Read 1 skills, Thought 4 time(s)',
    'Read skill engram-memory',
    'Used Engram / Mem get observation',
    'Nexus ' + marker,
  ];
  const run = (a: string[]) =>
    inspectMiniMax(row('minimax'), 42, () => normalizeCapture(a.join('\n'), 42));
  for (let i = 0; i < lines.length; i++) {
    const r = run(lines.filter((_, n) => n !== i));
    assert.equal(r.result, undefined);
    assert.equal(r.diagnostic.category, i === 0 ? 'task' : 'incomplete');
    assert.deepEqual(Object.keys(r.diagnostic), ['category', 'durationMs']);
  }
  assert.equal(run([...lines, ...lines]).result, undefined);
  assert.equal(run(lines).result?.matched, true);
  const bad = run([...lines.slice(0, -1), 'Nexus ' + skill]);
  assert.equal(bad.diagnostic.category, 'complete');
  assert.equal(bad.result?.matched, false);
  const failed = inspectMiniMax(row('minimax'), 42, () => {
    throw Error('PRIVATE');
  });
  assert.equal(failed.diagnostic.category, 'reader');
  assert.doesNotMatch(JSON.stringify(failed), /PRIVATE/);
});
