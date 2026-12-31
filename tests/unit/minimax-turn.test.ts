import assert from 'node:assert/strict';
import test from 'node:test';
import { checkMiniMaxTurn } from '../../src/integrations/minimax-turn.js';

const id = {
  schemaVersion: 1,
  runId: 'private-run',
  turnId: 'private-turn',
  sessionId: 'private-session',
};
const message = { type: 'agent_message', id: 'm' };
const events = [
  { type: 'session.started' },
  { type: 'turn.started' },
  { type: 'item.completed', item: { type: 'reasoning', id: 'r', content: 'secret' } },
  { type: 'item.started', item: { ...message, contentDelta: '77' } },
  { type: 'item.completed', item: { ...message, content: '7753' } },
  { type: 'turn.completed' },
  {
    type: 'exec.completed',
    result: { ...id, type: 'exec.result', status: 'succeeded', output: '7753' },
  },
];
const encode = (rows: unknown[]) =>
  rows.map((row, i) => JSON.stringify({ ...id, sequence: i + 1, ...(row as object) })).join('\r\n');
const check = (index: number, patch: object) =>
  checkMiniMaxTurn(encode(events.map((e, i) => (i === index ? { ...e, ...patch } : e))), '7753');

test('checks the nested exec result against the completed answer without retaining content', () => {
  assert.deepEqual(checkMiniMaxTurn(encode(events), '7753'), { status: 'MATCH' });
  assert.deepEqual(checkMiniMaxTurn(encode(events), '7754'), { status: 'MISMATCH' });
  assert.deepEqual(checkMiniMaxTurn(encode(events.filter((_, i) => i !== 3)), '7753'), {
    status: 'MATCH',
  });
});
test('rejects a correct answer with conflicting or private intermediate evidence', () => {
  for (const result of [
    check(3, { item: { ...message, type: 'tool_call' } }),
    check(4, { item: { ...message, content: '7754' } }),
    check(4, { turnId: 'other' }),
    check(4, { sequence: 12 }),
    check(5, { type: 'turn.failed' }),
    check(6, { result: { ...events[6].result, sessionId: 'other' } }),
    check(6, { result: { ...events[6].result, status: 'failed' } }),
    check(6, { result: { ...events[6].result, error: 'secret' } }),
    check(6, { output: '7753', result: undefined }),
    check(0, { type: 'session.resumed' }),
  ])
    assert.deepEqual(result, { status: 'INCONCLUSIVE' });
});
test('incomplete, duplicate, malformed and oversized evidence fail closed', () => {
  const input = encode(events);
  for (const s of [
    input + '\nsecret',
    input + '\n' + input,
    encode(events.slice(0, -1)),
    encode([...events.slice(0, 4), ...events.slice(3)]),
    ' '.repeat(2 ** 21) + input,
  ])
    assert.deepEqual(checkMiniMaxTurn(s, '7753'), { status: 'INCONCLUSIVE' });
});
