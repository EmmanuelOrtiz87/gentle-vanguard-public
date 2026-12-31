import assert from 'node:assert/strict';
import { once } from 'node:events';
import { request, type IncomingMessage } from 'node:http';
import { text } from 'node:stream/consumers';
import { test, type TestContext } from 'node:test';
import { createKeyRegistryServer } from '../../src/integrations/key-registry-server.ts';

const key = 'synthetic-registry-marker';
const origin = 'http://127.0.0.1:4173';
const provider = {
  id: 'gemini',
  label: 'Gemini',
  configured: true,
  source: 'environment',
} as const;
const valid = JSON.stringify({
  prompt: 'hola',
  system: 'curso',
  model: 'gemini-flash-lite-latest',
});

async function fixture(t: TestContext, reply = 'respuesta') {
  const calls: { url: string; init?: RequestInit }[] = [];
  let reads = 0;
  const server = createKeyRegistryServer({
    resolve(id) {
      reads++;
      return { id, key, source: 'environment', origin: 'private-path' };
    },
    statuses() {
      reads++;
      return [{ ...provider, keyRedacted: 'synt****rker', origin: 'private-path' }];
    },
    async fetch(url, init) {
      calls.push({ url: String(url), init });
      if (reply === 'error') throw new Error(key);
      if (reply === 'denied') return new Response(key, { status: 403 });
      return Response.json({ candidates: [{ content: { parts: [{ text: reply }] } }] });
    },
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.close();
  });
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const { port } = address;
  async function send(path: string, method: string, headers: Record<string, string>, body = '') {
    const req = request({
      host: '127.0.0.1',
      port,
      path,
      method,
      agent: false,
      headers: { 'content-type': 'application/json', ...headers },
    });
    const response = once(req, 'response');
    req.end(body);
    const [res] = (await response) as [IncomingMessage];
    return {
      status: res.statusCode,
      cors: res.headers['access-control-allow-origin'],
      body: await text(res),
    };
  }
  return { calls, reads: () => reads, send };
}

test('rechaza antes de leer claves o usar el proveedor, incluso en preflight', async (t) => {
  const f = await fixture(t);
  const denied: Record<string, string>[] = [
    {},
    { origin: 'null' },
    { origin: 'https://example.invalid' },
    { origin: 'http://127.0.0.1:4174' },
    { origin, host: 'example.invalid' },
  ];
  for (const headers of denied) {
    for (const [path, method] of [
      ['/keys', 'GET'],
      ['/llm', 'OPTIONS'],
      ['/llm', 'POST'],
    ]) {
      const res = await f.send(path, method, headers, method === 'POST' ? valid : '');
      assert.equal(res.status, 403);
      assert.equal(res.cors, undefined);
    }
  }
  assert.equal((await f.send('/health', 'GET', { host: 'example.invalid' })).status, 403);
  assert.equal(f.reads(), 0);
  assert.equal(f.calls.length, 0);
});

test('conserva health y permite solo metadatos y llamadas de Academy', async (t) => {
  const f = await fixture(t);
  assert.equal((await f.send('/health', 'GET', {})).status, 200);
  assert.equal((await f.send('/llm', 'OPTIONS', { origin })).status, 204);
  const keys = await f.send('/keys', 'GET', { origin: 'http://localhost:4173' });
  assert.equal(keys.cors, 'http://localhost:4173');
  assert.deepEqual(JSON.parse(keys.body), { providers: [provider] });
  const res = await f.send('/llm', 'POST', { origin }, valid);
  assert.equal(res.status, 200);
  assert.equal(res.cors, origin);
  assert.equal(JSON.parse(res.body).text, 'respuesta');
  assert.equal(f.calls.length, 1);
  const { url, init } = f.calls[0];
  assert.equal(new URL(url).search, '');
  assert.equal(new Headers(init?.headers).get('x-goog-api-key'), key);
  assert.equal(init?.redirect, 'error');
  assert.ok(!String(init?.body).includes(key) && !res.body.includes(key));
});

test('rechaza entradas inválidas y limita bytes antes de resolver claves', async (t) => {
  const f = await fixture(t);
  const post = (body: string) => f.send('/llm', 'POST', { origin }, body);
  for (const body of [
    'null',
    '{',
    '{}',
    '{"prompt":1}',
    '{"prompt":" "}',
    '{"prompt":"a","system":2}',
    '{"prompt":"a","model":"x/y"}',
    '{"prompt":"a","provider":"otro"}',
  ]) {
    assert.equal((await post(body)).status, 400);
  }
  assert.equal((await post(JSON.stringify({ prompt: 'é'.repeat(33000) }))).status, 413);
  const plain = await f.send('/llm', 'POST', { origin, 'content-type': 'text/plain' }, valid);
  assert.equal(plain.status, 415);
  assert.equal(f.reads(), 0);
  assert.equal(f.calls.length, 0);
});

test('no devuelve la clave ni en excepciones ni en respuestas del proveedor', async (t) => {
  const logs: unknown[] = [];
  for (const level of ['log', 'warn', 'error'] as const) {
    t.mock.method(console, level, (...args: unknown[]) => logs.push(...args));
  }
  for (const reply of ['error', key, 'denied']) {
    const f = await fixture(t, reply);
    const res = await f.send('/llm', 'POST', { origin }, valid);
    assert.equal(res.status, reply === 'denied' ? 403 : 502);
    assert.ok(!res.body.includes(key));
  }
  assert.equal(logs.length, 0);
});
