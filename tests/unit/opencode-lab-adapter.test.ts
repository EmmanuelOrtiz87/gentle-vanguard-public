import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  labEvidence,
  matchPair,
  model,
  observationTool,
  openAdapter,
} from '../../src/integrations/opencode-lab-adapter.ts';

const calls = [
  { name: 'skill', arguments: { name: 'gv-lab' } },
  { name: observationTool, arguments: { id: 42 } },
];
const text = calls.map((c) => JSON.stringify(c)).join('\n');
test('accepts only the exact lab pair and observation', () => {
  assert.ok(matchPair(text, 42));
  for (const other of [
    text.replace('42', '43'),
    text.replace('42', '"42"'),
    text.replace('42', '42,"other":1'),
    text.replace('42', '7,"id":42'),
    text.replace('skill', 'shell'),
    text.replace('gv-lab', 'other'),
    text + '\n' + text,
    'comment ' + text,
    'invalid',
    text.split('\n').reverse().join('\n'),
  ])
    assert.equal(matchPair(other, 42), false);
  assert.throws(() => matchPair(text, -1));
});

test('loopback limits translation to one authorized exchange and blocks other tools', async (t) => {
  let hits = 0;
  const server = await openAdapter(42, 'task', async () => {
    hits++;
    return { content: text };
  });
  t.after(() => server.close());
  const send = (tools = calls, m = 'task', url = server.baseURL) =>
    fetch(url + '/chat/completions', {
      method: 'POST',
      body: JSON.stringify({
        model,
        messages: [{ role: 'user', content: m }],
        tools: tools.map((c) => ({ function: { name: c.name } })),
      }),
    });
  assert.equal((await send(calls, 'task', server.baseURL + 'x')).status, 403);
  assert.equal((await send([...calls, { name: 'shell', arguments: { id: 42 } }])).status, 400);
  assert.equal(hits, 0);
  assert.equal((await send(calls, 'different')).status, 400);
  assert.equal(hits, 0);
  const response = await (await send(calls, JSON.stringify('task'))).text();
  assert.match(response, /tool_calls/);
  assert.match(response, /engramlab_mem_get_observation/);
  assert.doesNotMatch(await (await send()).text(), /tool_calls/);
});

const ids = new Map(calls.map((c) => [c.name, 'call_' + c.name]));
const tools = calls.map((c) => ({
  type: 'tool_use',
  sessionID: 'ses_lab',
  part: {
    tool: c.name,
    callID: ids.get(c.name),
    state: { input: c.arguments, status: 'completed' },
  },
}));
const result = {
  type: 'text',
  sessionID: 'ses_lab',
  part: { text: '0123456789abcdef abcdef0123456789' },
};
const encode = (rows: unknown[]) => rows.map((r) => JSON.stringify(r)).join('\n');
test('requires two successful invocations in a single session before the answer', () => {
  const output = encode([tools[1], tools[0], result]);
  assert.throws(() => labEvidence(output.replace('call_skill', 'other'), 0, 42, ids));
  assert.equal(labEvidence(output, 0, 42, ids).answer, result.part.text);
  for (const status of [null, 1, 7]) assert.throws(() => labEvidence(output, status, 42, ids));
  for (const rows of [
    [result],
    [tools[0], result],
    [...tools, tools[0], result],
    [...tools, { ...result, sessionID: 'ses_other' }],
    [result, ...tools],
    [...tools, result, result],
  ])
    assert.throws(() => labEvidence(encode(rows), 0, 42, ids));
  assert.throws(() => labEvidence(output.replace('completed', 'error'), 0, 42, ids));
  assert.throws(() => labEvidence(output, 0, 43, ids));
});

test('Desktop CLI uses id for skill and call, never requests history', () => {
  const input = text.replace('"name":"gv-lab"', '"id":"gv-lab"');
  assert.equal(matchPair(input, 42, 'v2'), true);
  assert.equal(matchPair(input, 42), false);
  assert.equal(matchPair(text, 42, 'v2'), false);
  const current = input.replace('"id":42', '"id":42,"include_history":false');
  assert.equal(matchPair(current, 42, 'v2-current'), true);
  assert.equal(matchPair(current.replace('false', 'true'), 42, 'v2-current'), false);
  const events = tools.map((t) => ({
    ...t,
    part: {
      tool: t.part.tool,
      id: t.part.callID,
      state: { ...t.part.state, input: t.part.tool === 'skill' ? { id: 'gv-lab' } : { id: 42 } },
    },
  }));
  const stdout = encode([...events, result]);
  assert.equal(labEvidence(stdout, 0, 42, ids, 'v2').answer, result.part.text);
  assert.throws(() => labEvidence(stdout, 0, 42, ids));
  assert.throws(() => labEvidence(stdout.replace('call_skill', 'other'), 0, 42, ids, 'v2'));
});

test('both protocols keep the task and reject malformed pairs without leaking output', async (t) => {
  for (const desktop of [false, true]) {
    const server = await openAdapter(
      42,
      'task',
      async (q) => {
        assert.equal(q.messages[0].content, 'task');
        assert.equal(q.messages.length, 2);
        const guidance = String(q.messages[1].content);
        assert.equal(q.messages[1].role, 'system');
        assert.match(guidance, /integer id/);
        assert.match(guidance, desktop ? /string id/ : /string name/);
        assert.doesNotMatch(guidance, /42|gv-lab|[a-f0-9]{16}/);
        const pair = desktop ? text.replace('"name":"gv-lab"', '"id":"gv-lab"') : text;
        return { content: pair.replace('42', '43') };
      },
      desktop,
    );
    t.after(() => server.close());
    const reply = await fetch(server.baseURL + '/chat/completions', {
      method: 'POST',
      body: JSON.stringify({
        model,
        messages: [{ role: 'user', content: 'task' }],
        tools: calls.map((c) => ({ function: { name: c.name } })),
      }),
    });
    assert.equal(reply.status, 200);
    assert.equal(server.translated(), false);
    assert.equal(server.diagnostic(), 'pair-mismatch');
  }
});
test('v1 separates provider and output errors', async (t) => {
  for (const state of ['provider-error', 'wrong-line-count', 'empty-output']) {
    const server = await openAdapter(42, 'task', async () => {
      if (state === 'provider-error') throw Error('private');
      return { content: state === 'empty-output' ? '' : 'private' };
    });
    t.after(() => server.close());
    await fetch(server.baseURL + '/chat/completions', {
      method: 'POST',
      body: JSON.stringify({
        model,
        messages: [{ role: 'user', content: 'task' }],
        tools: calls.map((c) => ({ function: { name: c.name } })),
      }),
    });
    assert.equal(server.diagnostic(), state);
  }
});

for (const desktop of [false, true])
  test(
    (desktop ? 'v2' : 'v1') +
      ' final format guidance contains no answer and never dispatches again',
    async (t) => {
      const server = await openAdapter(
        42,
        'task',
        async (q) => {
          if (!q.messages.some((m) => m.role === 'tool'))
            return { content: desktop ? text.replace('"name":"gv-lab"', '"id":"gv-lab"') : text };
          const last = q.messages.at(-1)!;
          assert.equal(last.role, 'system');
          assert.match(String(last.content), /opencode=/);
          assert.doesNotMatch(String(last.content), /[a-f0-9]{16}/);
          return { content: 'incorrect' };
        },
        desktop,
      );
      t.after(() => server.close());
      const send = (extra: unknown[]) =>
        fetch(server.baseURL + '/chat/completions', {
          method: 'POST',
          body: JSON.stringify({
            model,
            messages: [{ role: 'user', content: 'task' }, ...extra],
            tools: calls.map((c) => ({ function: { name: c.name } })),
          }),
        });
      assert.match(await (await send([])).text(), /tool_calls/);
      const output = await (
        await send([
          { role: 'tool', content: 'a' },
          { role: 'tool', content: 'b' },
        ])
      ).text();
      assert.match(output, /incorrect/);
      assert.doesNotMatch(output, /tool_calls/);
    },
  );
