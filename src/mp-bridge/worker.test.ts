#!/usr/bin/env node

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { paymentNotice, testSecret } from './payment-notice.fixture.js';
import worker from './worker.js';
import catalog from './catalog.json';
import { rateUrl } from './bcra.js';

const date = new Date(Date.now() - 86400000).toISOString().slice(0,10);
const confirmed = {catalogRevision:catalog.revision,quote:{usd:20,ars:30000,rate:1500,date}};
const bcra = () => Response.json({status:200,results:[{idVariable:4,detalle:[{fecha:date,valor:1500}]}]});

const env = {
  MP_WEBHOOK_SECRET: testSecret,
  MP_ACCESS_TOKEN: 'TEST-123',
  MP_PUBLIC_KEY: 'TEST-PUB',
  MP_BRIDGE_SECRET: 's3cret',
  CRM_WEBHOOK_URL: '',
};

function req(path: string, init: RequestInit = {}): Promise<Response> {
  return worker.fetch(new Request(`https://gv-mp-bridge.test${path}`, init),
    path === '/api/mp/preference' ? {...env,SALES_KV:fakeKV().kv} : env);
}

test('health expone estado sin secretos', async () => {
  const res = await req('/api/mp/health');
  assert.equal(res.status, 200);
  const body = (await res.json()) as { ok: boolean; hasToken: boolean; hasPublicKey: boolean };
  assert.equal(body.ok, true);
  assert.equal(body.hasToken, true);
  assert.equal(body.hasPublicKey, true);
});

test('preference exige secreto compartido cuando esta definido', async () => {
  const res = await req('/api/mp/preference', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ tier: 'ebook-micro', title: 'Test', unitPrice: 20 }),
  });
  assert.equal(res.status, 401);
});

test('preference rechaza unitPrice invalido', async () => {
  const res = await req('/api/mp/preference', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-bridge-secret': 's3cret' },
    body: JSON.stringify({ tier: 'ebook-micro', title: 'Test', unitPrice: 0 }),
  });
  assert.equal(res.status, 400);
});

test('preference sin token configurado devuelve 500', async () => {
  const res = await worker.fetch(
    new Request('https://gv-mp-bridge.test/api/mp/preference', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-bridge-secret': 's3cret' },
      body: JSON.stringify({ tier: 'x', title: 'T', unitPrice: 10 }),
    }),
    { MP_PUBLIC_KEY: 'k' },
  );
  assert.equal(res.status, 500);
});

test('webhook sin firma devuelve 401', async () => {
  const res = await req('/api/mp/webhook', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'payment', data: {} }),
  });
  assert.equal(res.status, 401);
});

test('ruta desconocida devuelve 404', async () => {
  const res = await req('/nope');
  assert.equal(res.status, 404);
});

test('OPTIONS responde CORS', async () => {
  const res = await req('/api/mp/preference', { method: 'OPTIONS' });
  assert.equal(res.status, 204);
  assert.ok(res.headers.get('access-control-allow-origin'));
});

test('preference responde con cabeceras CORS (sin esto el navegador bloquea la respuesta y el checkout nunca llega a MP)', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0]) => String(input)===rateUrl ? bcra() :
    new Response(JSON.stringify({ id: 'pref-cors', init_point: 'https://mp.test/checkout/1' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })) as typeof globalThis.fetch;
  try {
    const origin = 'https://gentlevanguard.github.io';
    // Camino de error (producto desconocido) y camino de éxito: los DOS deben
    // bring CORS. Si sólo uno lo tiene, el navegador igual corta el flujo.
    const rejected = await req('/api/mp/preference', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: origin, 'x-bridge-secret': 's3cret' },
      body: JSON.stringify({ tier: 'ebook-micro', slug: 'no-existe', title: 'T', unitPrice: 20 }),
    });
    assert.equal(rejected.headers.get('access-control-allow-origin'), origin);

    const ok = await req('/api/mp/preference', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: origin, 'x-bridge-secret': 's3cret' },
      body: JSON.stringify({ tier: 'ebook-micro', slug: '50-prompts-emprendedores', title: 'T', unitPrice: 20, ...confirmed }),
    });
    assert.equal(ok.status,200);
    assert.equal(ok.headers.get('access-control-allow-origin'), origin);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('notification_url apunta al WORKER, no a la landing (regresión)', async () => {
  const originalFetch = globalThis.fetch;
  const calls: Array<{ url: string; body: string }> = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if(url===rateUrl) return bcra();
    if (url.includes('/checkout/preferences')) {
      calls.push({ url, body: String(init?.body ?? '') });
      return new Response(JSON.stringify({ id: 'pref-1', init_point: 'https://mp.test/checkout/1' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return originalFetch(input, init);
  }) as typeof fetch;

  try {
    const res = await req('/api/mp/preference', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-bridge-secret': 's3cret' },
      body: JSON.stringify({
        slug: 'chatgpt-docentes',
        ...confirmed,
        tier: 'ebook-micro',
        title: 'Test',
        unitPrice: 20,
        backUrl: 'https://landing-maliciosa.com',
      }),
    });
    assert.equal(res.status, 200);
    assert.equal(calls.length, 1, 'debería haber llamado a la API de MP');
    const payload = JSON.parse(calls[0].body) as { notification_url: string };
    assert.equal(payload.notification_url, 'https://gv-mp-bridge.test/api/mp/webhook?source_news=webhooks');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

// ─── Cola at-least-once (SALES_KV): pending / ack / auth ────────────────────

/** KV fake in-memory. */
function fakeKV(): {
  store: Map<string, string>;
  kv: {
    get(k: string): Promise<string | null>;
    put(k: string, v: string, o?: { expirationTtl?: number }): Promise<void>;
    delete(k: string): Promise<void>;
    list(o?: { prefix?: string }): Promise<{ keys: Array<{ name: string }> }>;
  };
} {
  const store = new Map<string, string>();
  return {
    store,
    kv: {
      get: async (k) => store.get(k) ?? null,
      put: async (k, v) => void store.set(k, v),
      delete: async (k) => void store.delete(k),
      list: async (o) => ({
        keys: [...store.keys()].filter((k) => !o?.prefix || k.startsWith(o.prefix)).map((name) => ({ name })),
      }),
    },
  };
}

test('sales/pending sin SALES_KV devuelve 500', async () => {
  const res = await worker.fetch(
    new Request('https://gv-mp-bridge.test/api/mp/sales/pending', { headers: { 'x-poll-secret': 'poll-secret' } }),
    { ...env, SALES_POLL_SECRET: 'poll-secret' },
  );
  assert.equal(res.status, 500);
});

test('sin autorización no se consulta la cuenta ni se lee o altera la cola', async (t) => {
  const { kv, store } = fakeKV();
  const fetchMock = t.mock.method(globalThis, 'fetch', async () => Response.json({}));
  const list = t.mock.method(kv, 'list');
  const remove = t.mock.method(kv, 'delete');
  store.set('sale:1:ref', '{}');
  for (const [secret, header, expected] of [
    [undefined, 'poll-secret', 503], ['', '', 503], ['  ', '', 503],
    ['poll-secret', undefined, 401], ['poll-secret', 'otro', 401],
  ] as const) {
    const lab = { ...env, SALES_KV: kv, SALES_POLL_SECRET: secret };
    for (const path of ['sales/pending', 'sales/ack', 'diag']) {
      const response = await worker.fetch(new Request('https://gv-mp-bridge.test/api/mp/' + path, {
        headers: header === undefined ? {} : { 'x-poll-secret': header },
        ...(path === 'sales/ack' ? { method: 'POST', body: JSON.stringify({ keys: ['sale:1:ref'] }) } : {}),
      }), lab);
      assert.equal(response.status, expected, path);
      if (path === 'diag') assert.deepEqual(await response.json(), { ok: false });
    }
  }
  assert.equal(fetchMock.mock.callCount(), 0);
  assert.equal(list.mock.callCount(), 0);
  assert.equal(remove.mock.callCount(), 0);
  assert.equal(store.size, 1);
});

test('diagnóstico autorizado solo devuelve estados, incluso ante un error del proveedor', async (t) => {
  const sentinel = 'synthetic-account-marker';
  const lab = { ...env, SALES_POLL_SECRET: 'poll-secret', MP_ACCESS_TOKEN: sentinel };
  const diagnose = () => worker.fetch(new Request('https://gv-mp-bridge.test/api/mp/diag', {
    headers: { 'x-poll-secret': 'poll-secret' },
  }), lab);
  let fail = false;
  const probe = t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (fail) throw new Error(sentinel);
    const status = url.includes('mercadolibre') ? 200 : 403;
    return Response.json({ id: sentinel, nickname: sentinel, message: sentinel }, { status });
  });
  const result = await diagnose();
  assert.equal(result.status, 200);
  assert.equal(result.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await result.json(), {
    ok: true, results: [{ httpStatus: 200, ok: true }, { httpStatus: 403, ok: false }],
  });
  fail = true;
  assert.deepEqual(await (await diagnose()).json(), {
    ok: false, results: [{ httpStatus: null, ok: false }, { httpStatus: null, ok: false }],
  });
  lab.MP_ACCESS_TOKEN = '';
  const missing = await diagnose();
  assert.equal(missing.status, 503);
  assert.deepEqual(await missing.json(), { ok: false });
  assert.equal(probe.mock.callCount(), 4);
});

test('Academy local conserva la compra al reintentar y bloquea descargas tras el reembolso', async (t) => {
  const { store, kv } = fakeKV();
  let reads = 0;
  const lab = {
    ...env,
    SALES_KV: kv,
    SALES_POLL_SECRET: testSecret,
    READER: {
      async fetch(request: Request) {
        assert.equal(new URL(request.url).pathname, '/ebook-micro-50-prompts-emprendedores.bin');
        reads++;
        return new Response('contenido de ensayo');
      },
    },
  };
  const payment = {
    id: 781,
    external_reference: '',
    status: 'pending',
    currency_id: 'ARS',
    transaction_amount: confirmed.quote.ars,
    transaction_amount_refunded: 0,
  };
  t.mock.method(
    globalThis,
    'fetch',
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      if (String(input) === rateUrl) return bcra();
      const path = new URL(String(input)).pathname;
      if (path === '/checkout/preferences') {
        payment.external_reference = JSON.parse(String(init?.body)).external_reference;
        return Response.json({ id: 'lab', init_point: 'https://test.invalid/checkout' });
      }
      assert.equal(path, '/v1/payments/781');
      return Response.json(payment);
    },
  );
  const checkout = await worker.fetch(
    new Request('https://test.invalid/api/mp/preference', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-bridge-secret': env.MP_BRIDGE_SECRET },
      body: JSON.stringify({
        tier: 'ebook-micro',
        slug: '50-prompts-emprendedores',
        unitPrice: confirmed.quote.usd,
        ...confirmed,
      }),
    }),
    lab,
  );
  assert.equal(checkout.status, 200);
  const { externalReference: ref, deliveryProof: proof } = await checkout.json();
  assert.equal(ref, payment.external_reference);
  const notify = () => worker.fetch(paymentNotice(payment.id), lab);
  const download = () =>
    worker.fetch(
      new Request('https://test.invalid/api/mp/download', {
        method: 'POST',
        body: JSON.stringify({ ref, proof }),
      }),
      lab,
    );
  assert.equal((await notify()).status, 200);
  assert.equal((await download()).status, 409);
  assert.equal(store.size, 1);
  payment.status = 'approved';
  const quote = store.get('fx:' + ref);
  assert.ok(quote);
  store.delete('fx:' + ref);
  assert.equal((await notify()).status, 503);
  assert.equal(store.size, 0);
  await kv.put('fx:' + ref, quote);
  const retries = await Promise.all([notify(), notify()]);
  assert.deepEqual(
    retries.map((r) => r.status),
    [200, 200],
  );
  assert.equal(store.size, 4);
  for (const key of ['sale:781:', 'consumer:portal:781:']) {
    assert.equal(JSON.parse(store.get(key + ref) ?? '{}').verifiedQuote.ars, confirmed.quote.ars);
  }
  assert.equal(await (await download()).text(), 'contenido de ensayo');
  payment.status = 'refunded';
  payment.transaction_amount_refunded = confirmed.quote.ars;
  assert.equal((await notify()).status, 200);
  assert.equal((await notify()).status, 200);
  const pending = await worker.fetch(
    new Request('https://test.invalid/api/mp/sales/pending?consumer=portal', {
      headers: { 'x-poll-secret': testSecret },
    }),
    lab,
  );
  const { sales } = (await pending.json()) as { sales: { status: string; paymentId: string }[] };
  assert.deepEqual(sales.map((s) => s.status).sort(), ['approved', 'refunded']);
  assert.ok(sales.every((s) => s.paymentId === '781'));
  assert.equal([...store.keys()].filter((k) => k.startsWith('sale:')).length, 1);
  assert.equal((await download()).status, 409);
  assert.equal(reads, 1);
});

test('una devolución parcial o ambigua no emite una revocación total', async (t) => {
  const { store, kv } = fakeKV();
  const payment = {
    id: 782,
    status: 'refunded',
    transaction_amount: 100,
    transaction_amount_refunded: 20,
  };
  t.mock.method(globalThis, 'fetch', async () => Response.json(payment));
  const send = () => worker.fetch(paymentNotice(782), { ...env, SALES_KV: kv });
  assert.notEqual((await send()).status, 200);
  assert.equal(store.size, 0);
  payment.transaction_amount_refunded = 100;
  assert.equal((await worker.fetch(paymentNotice(782), env)).status, 503);
  assert.equal((await send()).status, 200);
  assert.equal(store.size, 1);
});

test('cola: webhook aprobado encola → pending lista → ack borra', async () => {
  const { store, kv } = fakeKV();
  const envKv = { ...env, SALES_KV: kv, SALES_POLL_SECRET: 'poll-secret' };

  // Simular webhook aprobado (mock de verifyPayment contra la API de MP).
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('/v1/payments/')) {
      return new Response(
        JSON.stringify({
          id: 999,
          status: 'approved',
          status_detail: 'accredited',
          transaction_amount: 10,
          currency_id: 'USD',
          external_reference: 'gv-test-abc',
          payer: { email: 'buyer@test.com' },
          payment_method_id: 'master',
          date_approved: '2026-09-22T12:00:00Z',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    return originalFetch(input);
  }) as typeof fetch;

  try {
    const wh = await worker.fetch(
      paymentNotice(999),
      envKv,
    );
    assert.equal(wh.status, 200);
    assert.equal(store.size, 2, 'la venta queda encolada: fan-out de una clave por consumidor');

    // pending sin secret → 401
    const denied = await worker.fetch(
      new Request('https://gv-mp-bridge.test/api/mp/sales/pending'),
      envKv,
    );
    assert.equal(denied.status, 401);

    // pending con secret → 1 venta con _key
    const pend = await worker.fetch(
      new Request('https://gv-mp-bridge.test/api/mp/sales/pending', {
        headers: { 'x-poll-secret': 'poll-secret' },
      }),
      envKv,
    );
    assert.equal(pend.status, 200);
    const pendBody = (await pend.json()) as { count: number; sales: Array<{ paymentId: string; _key: string }> };
    assert.equal(pendBody.count, 1);
    assert.equal(pendBody.sales[0].paymentId, '999');
    assert.ok(pendBody.sales[0]._key.startsWith('sale:'));

    // Fan-out: la venta se encoló para CADA consumidor. El ack del CRM solo
    // borra la suya — la del portal sobrevive (es el punto del fan-out).
    assert.equal(store.size, 2, 'fan-out: una clave por consumidor');
    const portalKey = [...store.keys()].find((k) => k.startsWith('consumer:portal:'));
    assert.ok(portalKey, 'debe existir una clave consumer:portal:');

    // ack con la key → borra SOLO la de este consumidor
    const ack = await worker.fetch(
      new Request('https://gv-mp-bridge.test/api/mp/sales/ack', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-poll-secret': 'poll-secret' },
        body: JSON.stringify({ keys: [pendBody.sales[0]._key] }),
      }),
      envKv,
    );
    assert.equal(ack.status, 200);
    const ackBody = (await ack.json()) as { acked: number; consumer: string };
    assert.equal(ackBody.acked, 1);
    assert.equal(ackBody.consumer, 'crm', 'el default sigue siendo el CRM');
    assert.equal(store.size, 1, 'solo desaparece la cola del CRM');
    assert.ok([...store.keys()].includes(portalKey!), 'la cola del portal NO se toca');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('cola: fan-out — pending por consumidor devuelve SU cola', async () => {
  const { store, kv } = fakeKV();
  const envKv = { ...env, SALES_KV: kv, SALES_POLL_SECRET: 'poll-secret' };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    if (String(input).includes('/v1/payments/')) {
      return new Response(JSON.stringify({ id: 777, status: 'approved' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return originalFetch(input);
  }) as typeof fetch;
  try {
    const wh = await worker.fetch(
      paymentNotice(777),
      envKv,
    );
    assert.equal(wh.status, 200);
    assert.equal(store.size, 2, 'la venta va a las dos colas');

    const crm = await worker.fetch(
      new Request('https://gv-mp-bridge.test/api/mp/sales/pending?consumer=crm', {
        headers: { 'x-poll-secret': 'poll-secret' },
      }),
      envKv,
    );
    const crmBody = (await crm.json()) as { count: number; sales: Array<{ _key: string; _consumer: string }> };
    assert.equal(crmBody.count, 1);
    assert.equal(crmBody.sales[0]._consumer, 'crm');
    assert.ok(crmBody.sales[0]._key.startsWith('sale:'));
    assert.ok(!crmBody.sales[0]._key.includes('consumer:'), 'el CRM no ve la cola del portal');

    const portal = await worker.fetch(
      new Request('https://gv-mp-bridge.test/api/mp/sales/pending?consumer=portal', {
        headers: { 'x-poll-secret': 'poll-secret' },
      }),
      envKv,
    );
    const portalBody = (await portal.json()) as { count: number; sales: Array<{ _key: string; _consumer: string }> };
    assert.equal(portalBody.count, 1, 'el portal ve la misma venta');
    assert.equal(portalBody.sales[0]._consumer, 'portal');
    assert.ok(portalBody.sales[0]._key.startsWith('consumer:portal:'));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('cola: el ack de un consumidor NO puede borrar claves de otro', async () => {
  const { store, kv } = fakeKV();
  const envKv = { ...env, SALES_KV: kv, SALES_POLL_SECRET: 'poll-secret' };
  store.set('sale:1:ref-crm', JSON.stringify({ paymentId: '1' }));
  store.set('consumer:portal:1:ref-portal', JSON.stringify({ paymentId: '1' }));

  // El portal intenta ackear la clave del CRM → 400, y no borra nada.
  const cross = await worker.fetch(
    new Request('https://gv-mp-bridge.test/api/mp/sales/ack', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-poll-secret': 'poll-secret' },
      body: JSON.stringify({ keys: ['sale:1:ref-crm'], consumer: 'portal' }),
    }),
    envKv,
  );
  assert.equal(cross.status, 400, 'un consumidor no puede ackear la cola de otro');
  assert.equal(store.size, 2, 'no se borró ninguna clave');

  // El portal sí puede ackear la suya.
  const own = await worker.fetch(
    new Request('https://gv-mp-bridge.test/api/mp/sales/ack', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-poll-secret': 'poll-secret' },
      body: JSON.stringify({ keys: ['consumer:portal:1:ref-portal'], consumer: 'portal' }),
    }),
    envKv,
  );
  assert.equal(own.status, 200);
  assert.equal(store.size, 1);
  assert.ok([...store.keys()].includes('sale:1:ref-crm'), 'la cola del CRM queda intacta');
});

test('disputas verificadas quedan separadas de las ventas y sin datos personales', async (t) => {
  const { kv, store } = fakeKV();
  const lab = { ...env, SALES_KV: kv, SALES_POLL_SECRET: testSecret };
  const payment = {
    id: 880,
    status: 'in_mediation',
    transaction_amount: 100,
    currency_id: 'ARS',
    transaction_amount_refunded: 0,
    payer: { email: 'private@example.invalid' },
    external_reference: 'private',
  };
  t.mock.method(globalThis, 'fetch', async () => Response.json(payment));
  const send = () => worker.fetch(paymentNotice(880), lab);
  const read = (secret: string) =>
    new Request('https://test.invalid/api/mp/finance/events?paymentId=880', {
      headers: { 'x-poll-secret': secret },
    });
  assert.equal((await send()).status, 200);
  payment.status = 'charged_back';
  assert.equal((await send()).status, 200);
  assert.equal((await send()).status, 200);
  assert.equal(store.size, 2);
  assert.equal((await worker.fetch(read('wrong'), lab)).status, 401);
  assert.equal((await worker.fetch(read(''), { ...lab, SALES_POLL_SECRET: '' })).status, 503);
  const response = await worker.fetch(read(testSecret), lab);
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  const body = await response.text();
  assert.doesNotMatch(body, /private/);
  assert.deepEqual(
    JSON.parse(body)
      .events.map((e: { kind: string }) => e.kind)
      .sort(),
    ['charged_back', 'in_mediation'],
  );
  assert.ok([...store.keys()].every((key) => key.startsWith('finance:880:')));
  payment.status = 'approved';
  payment.transaction_amount_refunded = 25;
  assert.equal((await send()).status, 200);
  assert.match(await (await worker.fetch(read(testSecret), lab)).text(), /partial_refund/);
  assert.equal((await worker.fetch(paymentNotice(880), env)).status, 503);
});

test('cola: webhook no aprobado NO encola', async () => {
  const { store, kv } = fakeKV();
  const envKv = { ...env, SALES_KV: kv };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('/v1/payments/')) {
      return new Response(JSON.stringify({ id: 888, status: 'pending' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return originalFetch(input);
  }) as typeof fetch;
  try {
    const wh = await worker.fetch(
      paymentNotice(888),
      envKv,
    );
    assert.equal(wh.status, 200);
    assert.equal(store.size, 0, 'solo ventas approved se encolan');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('cola: ack rechaza keys inválidas', async () => {
  const { kv } = fakeKV();
  const res = await worker.fetch(
    new Request('https://gv-mp-bridge.test/api/mp/sales/ack', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-poll-secret': 'poll-secret' },
      body: JSON.stringify({ keys: ['otra-cosa'] }),
    }),
    { ...env, SALES_KV: kv, SALES_POLL_SECRET: 'poll-secret' },
  );
  assert.equal(res.status, 400);
});

test('si una cola no persiste, MP recibe un error y puede reintentar sin duplicar',async t=>{
  const {store,kv}=fakeKV();
  const put=kv.put;
  kv.put = async (key,body) => {
    if(key.startsWith('consumer:portal:')) throw new Error('KV offline');
    await put(key,body);
  };
  t.mock.method(globalThis,'fetch',async()=>Response.json({id:777,status:'approved',external_reference:'gv-test'}));
  const deliver=()=>worker.fetch(paymentNotice(777),{...env,SALES_KV:kv});
  assert.equal((await deliver()).status,500);
  kv.put=put;
  assert.equal((await deliver()).status,200);
  assert.equal(store.size,2);
});
