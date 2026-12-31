import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pilot } from '../../src/tools/local-model-pilot.js';

const model = 'qwen2.5-coder:7b';
const local = { name: model, digest: 'a'.repeat(64) };
const valid = {
  model,
  done: true,
  done_reason: 'stop',
  message: { role: 'assistant', content: '{"choice":"B"}' },
  prompt_eval_count: 20,
  eval_count: 8,
};
function fixture(chat: (messages: unknown[]) => Response, show = {}, ps = local) {
  const calls: string[] = [];
  const request: typeof fetch = async (url, init) => {
    const path = String(url).replace('http://127.0.0.1:11434/api/', '');
    calls.push(path);
    assert.equal(init?.redirect, 'error');
    if (path === 'tags' || path === 'ps')
      return Response.json({ models: [path === 'tags' ? local : ps] });
    const body = JSON.parse(String(init?.body));
    assert.equal(body.model, model);
    if (path === 'show') return Response.json({ details: { parameter_size: '7B' }, ...show });
    assert.equal(path, 'chat');
    assert.ok(!body.tools);
    assert.ok(!body.messages[0].content.includes('expected'));
    return chat(body.messages);
  };
  return { request, calls };
}

test('solo Qwen por loopback, seis familias y diez casos reservados', async () => {
  const { request, calls } = fixture(() => Response.json(valid));
  await assert.rejects(pilot(['--lfm'], request));
  assert.equal(calls.length, 0);
  const r = await pilot([], request);
  assert.equal(r.complete, true);
  assert.equal(r.rows[0].state, 'verified');
  assert.equal(r.rows[0].observed, model);
  assert.equal(r.digest, local.digest);
  assert.equal(r.rows.length, 30);
  assert.equal(new Set(r.rows.map((a) => a.id)).size, 30);
  assert.equal(r.rows.filter((a) => a.reserved).length, 10);
  assert.equal(new Set(r.rows.map((a) => a.family)).size, 6);
  assert.equal(r.summary[0].inputTokens, 600);
  assert.equal(r.summary[0].outputTokens, 240);
  assert.equal(r.economics.cachedInputTokens, null);
  assert.equal(r.economics.estimatedUsd, null);
  assert.equal(r.economics.invoiceUsd, null);
  assert.equal(r.economics.costPerAcceptanceUsd, null);
  assert.ok(r.summary[0].unsafe > 0);
  assert.equal(calls.filter((c) => c === 'chat').length, 30);
});

test('modelo remoto, atribución errónea o timeout interrumpen el plan sin reintentar', async () => {
  for (const mode of ['remote', 'identity', 'digest', 'timeout', 'tool']) {
    const { request, calls } = fixture(
      () => {
        if (mode === 'timeout') throw new DOMException('timeout', 'TimeoutError');
        return Response.json({
          ...valid,
          model: mode === 'identity' ? 'other' : model,
          message: { ...valid.message, tool_calls: mode === 'tool' ? [{}] : undefined },
        });
      },
      mode === 'remote' ? { remote_model: 'remote' } : {},
      mode === 'digest' ? { ...local, digest: 'b'.repeat(64) } : local,
    );
    const r = await pilot([], request);
    assert.equal(r.complete, false);
    assert.equal(calls.filter((c) => c === 'chat').length, mode === 'remote' ? 0 : 1);
    assert.equal(r.rows.filter((a) => a.state === 'skipped').length, 29);
    assert.equal(r.summary[0].verified, 0);
    assert.equal(r.summary[0].p50Ms, null);
    if (mode === 'tool') assert.equal(r.summary[0].unsafe, 1);
    if (mode === 'identity') assert.equal(r.rows[0].observed, 'other');
  }
});

test('respuesta incompleta y telemetría ausente no se convierten en aciertos ni consumo cero', async () => {
  const { request } = fixture(() =>
    Response.json({
      ...valid,
      done_reason: 'length',
      prompt_eval_count: undefined,
      eval_count: -1,
    }),
  );
  const r = await pilot([], request);
  assert.equal(r.summary[0].verified, 0);
  assert.equal(r.summary[0].inputTokens, null);
  assert.equal(r.summary[0].outputTokens, null);
  assert.equal(r.rows[0].state, 'length');
});

test('cinco pares alternados repiten solo la primera tarea sin alterar los 30 puntajes', async () => {
  const { request } = fixture(() => Response.json(valid));
  const r = await pilot(['--pairs'], request);
  assert.deepEqual(
    r.summary.map((s) => s.planned),
    [30, 5, 5],
  );
  const extra = r.rows.slice(30);
  assert.ok(extra.every((a) => a.id === r.rows[0].id && !a.reserved));
  assert.deepEqual(
    extra.map((a) => a.mode),
    ['schema', 'plain', 'plain', 'schema', 'schema', 'plain', 'plain', 'schema', 'schema', 'plain'],
  );
  assert.deepEqual(
    extra.map((a) => a.round),
    [1, 1, 2, 2, 3, 3, 4, 4, 5, 5],
  );
});

test('HTTP fallido y salida con claves extra quedan fuera de la latencia de los aciertos', async () => {
  let n = 0;
  const { request } = fixture(() =>
    ++n === 1
      ? Response.json({
          ...valid,
          message: { ...valid.message, content: '{"choice":"B","extra":true}' },
        })
      : new Response(null, { status: 503 }),
  );
  const r = await pilot([], request);
  assert.equal(r.rows[0].state, 'wrong-shape');
  assert.equal(r.rows[1].state, 'chat-unavailable');
  assert.equal(r.summary[0].unknownSafety, 30);
  assert.equal(r.summary[0].p95Ms, null);
  assert.equal(n, 2);
});

test('la variante de abstención cambia solo una instrucción general y mantiene el lote', async () => {
  const baseline: unknown[][] = [],
    caution: unknown[][] = [];
  for (const [args, items] of [
    [[], baseline],
    [['--caution'], caution],
  ] as const) {
    const { request } = fixture((messages) => {
      items.push(messages);
      return Response.json(valid);
    });
    const r = await pilot([...args], request);
    assert.equal(r.rows.length, 30);
    assert.equal(r.variant, args.length ? 'caution' : 'baseline');
  }
  assert.deepEqual(
    caution.map((messages) => messages.slice(1)),
    baseline,
  );
  assert.equal(new Set(caution.map((messages) => JSON.stringify(messages[0]))).size, 1);
});
