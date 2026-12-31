import assert from 'node:assert/strict';
import test from 'node:test';
import { probeOllamaReadback, readRequest } from '../../src/integrations/ollama-local-proof.js';
import { DEFAULT_OLLAMA_MODEL } from '../../src/eval/ollama-substrate.js';

const request = { name: 'read_file', arguments: { path: 'sample.json' } };
test('only the fixed sample can satisfy the readback request', () => {
  const text = (value: unknown) =>
    readRequest({ role: 'assistant', content: JSON.stringify(value) });
  assert.equal(text(request), 'text-adapter');
  const call = { function: request };
  assert.equal(readRequest({ role: 'assistant', tool_calls: [call] }), 'structured');
  assert.equal(readRequest({ role: 'assistant', tool_calls: [call, call] }), null);
  for (const bad of [
    { ...request, name: 'write_file' },
    { ...request, arguments: { path: '../sample.json' } },
    { ...request, arguments: { path: 'sample.json', cmd: 'other' } },
    { ...request, arguments: 'not json' },
  ])
    assert.equal(text(bad), null);
});

function simulate(scenario: string, native = false) {
  const model = native ? 'qwen3:1.7b' : DEFAULT_OLLAMA_MODEL;
  const paths: string[] = [];
  const item = { name: model, digest: 'local' };
  let marker = '';
  const http: typeof fetch = async (url, init) => {
    const endpoint = String(url).split('/').pop()!;
    assert.equal(String(url), 'http://127.0.0.1:11434/api/' + endpoint);
    assert.equal(init?.redirect, 'error');
    paths.push(endpoint);
    if (endpoint === 'tags') return Response.json({ models: scenario === 'missing' ? [] : [item] });
    if (endpoint === 'show')
      return Response.json({
        capabilities: ['tools'],
        remote_host: scenario === 'cloud' ? 'example.invalid' : undefined,
      });
    if (endpoint === 'ps') return Response.json({ models: scenario === 'warm' ? [item] : [] });
    assert.equal(endpoint, 'chat');
    const body = JSON.parse(String(init?.body));
    assert.equal(body.model, model);
    if (native) assert.equal(body.think, false);
    if (body.tools && scenario === 'native')
      return Response.json({
        done: true,
        model,
        message: { role: 'assistant', tool_calls: [{ function: request }] },
      });
    assert.equal(body.options.num_ctx, 2048);
    assert.equal(body.keep_alive, scenario === 'warm' ? undefined : body.tools ? '30s' : 0);
    const message = (content: string) =>
      Response.json({ done: true, model, message: { role: 'assistant', content } });
    if (body.tools)
      return message(scenario === 'invalid' ? 'read a file' : JSON.stringify(request));
    marker = JSON.parse(
      body.messages.find((m: { role: string }) => m.role === 'tool').content,
    ).ticket;
    assert.match(marker, /^[a-f0-9]{12}$/);
    assert.ok(!body.messages[0].content.includes(marker));
    return message(scenario === 'wrong' ? 'wrong' : marker);
  };
  return { http, paths, marker: () => marker };
}

test('native Qwen3 requires a structured request before reading the ticket', async () => {
  const text = simulate('cold', true);
  assert.equal((await probeOllamaReadback(text.http, true)).status, 'invalid-request');
  assert.equal(text.marker(), '');
  const sim = simulate('native', true);
  const result = await probeOllamaReadback(sim.http, true);
  assert.equal(result.status, 'verified');
  assert.equal(result.mode, 'structured');
});

for (const scenario of ['cold', 'warm', 'wrong', 'invalid', 'missing', 'cloud']) {
  test('local Ollama readback ' + scenario, async () => {
    const sim = simulate(scenario);
    const result = await probeOllamaReadback(sim.http);
    const expected =
      (
        {
          wrong: 'mismatch',
          invalid: 'invalid-request',
          missing: 'no-local-model',
          cloud: 'unsupported',
        } as Record<string, string>
      )[scenario] ?? 'verified';
    assert.equal(result.status, expected);
    assert.equal(
      sim.paths.filter((p) => p === 'chat').length,
      ['missing', 'cloud'].includes(scenario) ? 0 : scenario === 'invalid' ? 1 : 2,
    );
    if (sim.marker()) assert.ok(!JSON.stringify(result).includes(sim.marker()));
  });
}
