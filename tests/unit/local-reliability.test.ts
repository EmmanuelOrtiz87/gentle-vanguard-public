import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assess, measure, selectedModel } from '../../src/tools/local-reliability.js';
const model = 'qwen2.5-coder:7b';
const reply = {
  model,
  done: true,
  done_reason: 'stop',
  message: { role: 'assistant', content: '{"total":10}' },
};
test('LFM only by explicit selection and no unknown options', () => {
  assert.equal(selectedModel([]), model);
  assert.equal(selectedModel(['--lfm']), 'lfm24:latest');
  assert.throws(() => selectedModel(['--all']));
});
test('distinguish identity, length, invalid output and wrong values', () => {
  const score = (r: unknown) => assess(r as typeof reply, model, { total: 10 });
  assert.equal(score(reply), 'verified');
  assert.equal(score({ ...reply, model: 'different' }), 'model-mismatch');
  assert.equal(score({ ...reply, done_reason: 'length' }), 'length');
  for (const [content, state] of [
    ['text', 'invalid-json'],
    ['{"total":11}', 'total-mismatch'],
    ['{"total":10,"extra":1}', 'wrong-shape'],
  ])
    assert.equal(score({ ...reply, message: { ...reply.message, content } }), state);
});
test('stop before dispatch to remote proxy or after first timeout', async () => {
  for (const remote of [true, false]) {
    let calls = 0;
    const report = await measure([], async (url) => {
      calls++;
      if (String(url).endsWith('/show'))
        return Response.json({
          details: { parameter_size: '7B' },
          remote_host: remote ? 'cloud' : undefined,
        });
      throw new DOMException('timeout', 'TimeoutError');
    });
    assert.equal(calls, remote ? 1 : 2);
    assert.equal(report.allVerified, false);
    assert.equal(report.attempts[0].state, remote ? 'unavailable' : 'timeout');
    assert.equal(report.attempts.filter((a) => a.state === 'skipped').length, 11);
  }
});
test('score each generated prompt independently including reversed records', async () => {
  const report = await measure([], async (url, init) => {
    assert.equal(init?.redirect, 'error');
    if (String(url).endsWith('/show')) return Response.json({ details: { parameter_size: '7B' } });
    const { messages, format } = JSON.parse(String(init?.body));
    const [prompt, data] = messages[0].content.split('Records: ');
    const rows: Array<{ id: number; units: number; code: string }> = JSON.parse(data);
    const units = rows.map((row) => row.units);
    const ticket = rows.find((row) => prompt.includes('id ' + row.id + '.'))!.code;
    const content = JSON.stringify({
      ticket,
      ...(format?.properties.units ? { units } : { total: units.reduce((a, b) => a + b) }),
    });
    return Response.json({ ...reply, message: { role: 'assistant', content } });
  });
  assert.equal(report.allVerified, true);
  assert.deepEqual(
    report.summary.map((row) => row.verified),
    [4, 4, 4],
  );
});
