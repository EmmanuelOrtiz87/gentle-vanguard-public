import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  desktopLabRequest,
  desktopLabTools,
} from '../../src/integrations/opencode-desktop-lab-filter.ts';

const tool = (name: string) => ({
  type: 'function',
  function: { name, parameters: { type: 'object' } },
});
const pair = ['engramlab_mem_get_observation', 'skill'].map(tool);
test('only the two original lab definitions survive; the catalog stays intact', () => {
  const desktop = [tool('browser_click'), pair[0], tool('browser_heap_summary'), pair[1]];
  const result = desktopLabTools(desktop);
  assert.deepEqual(result, pair);
  assert.equal(result[0], pair[0]);
  assert.equal(result[1], pair[1]);
  assert.equal(desktop.length, 4);
  assert.deepEqual(desktopLabTools(pair), pair);
});
test('reject unknown, repeated, incomplete or malformed catalogs', () => {
  const known = tool('browser_wait');
  for (const catalog of [
    undefined,
    null,
    {},
    [],
    [known],
    pair.slice(1),
    [pair[0], known],
    [...pair, pair[0]],
    [...pair, known, known],
    [...pair, null],
    [...pair, {}],
    [...pair, { ...known, type: 'custom' }],
    ...[
      'browser_future',
      'browser_click ',
      'Browser_click',
      'shell',
      'skill2',
      'engramlab_mem_save',
    ].map((name) => [...pair, tool(name)]),
  ])
    assert.throws(() => desktopLabTools(catalog));
});

test('Desktop Medium is incompatible with local Qwen; preserve the prompt and other options', () => {
  const request = {
    model: 'qwen2.5-coder:7b',
    tools: [...pair, tool('browser_wait')],
    messages: [{ role: 'user', content: 'test' }],
    stream: true,
    reasoning_effort: 'medium',
  };
  assert.deepEqual(desktopLabRequest(request), {
    model: request.model,
    tools: pair,
    messages: request.messages,
    stream: true,
  });
  assert.equal(request.reasoning_effort, 'medium');
  assert.equal(
    desktopLabRequest({ ...request, reasoning_effort: 'high' }).reasoning_effort,
    'high',
  );
  assert.throws(() => desktopLabRequest({ ...request, model: 'other' }));
  assert.throws(() => desktopLabRequest({ ...request, tools: [...pair, tool('browser_other')] }));
});
