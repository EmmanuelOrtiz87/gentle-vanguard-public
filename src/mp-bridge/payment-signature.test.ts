import { test } from 'node:test';
import assert from 'node:assert/strict';
import { signedPaymentId } from './payment-signature.js';
import worker from './worker.js';
import { paymentNotice, testSecret } from './payment-notice.fixture.js';

const env = { MP_ACCESS_TOKEN: 'offline', MP_WEBHOOK_SECRET: testSecret };

test('rejects untrusted notifications before any API call or delivery', async (t) => {
  const api = t.mock.method(globalThis, 'fetch', async () => Response.json({ status: 'approved' }));
  const post = (r: Request) => worker.fetch(r, env);
  const missing = await worker.fetch(paymentNotice(123), { MP_ACCESS_TOKEN: 'offline' });
  assert.equal(missing.status, 503);
  const now = Math.floor(Date.now() / 1000);
  for (const r of [
    paymentNotice(123, now, 'wrong'),
    paymentNotice(123, now - 301),
    paymentNotice(123, now + 310),
  ]) {
    assert.equal((await post(r)).status, 401);
  }
  for (const header of ['x-signature', 'x-request-id']) {
    const r = paymentNotice(123);
    r.headers.delete(header);
    assert.equal((await post(r)).status, 401);
  }
  for (const extra of [',ts=1', ',v1=bad', ',v1=' + '0'.repeat(64)]) {
    const r = paymentNotice(123);
    r.headers.append('x-signature', extra.slice(1));
    assert.equal((await post(r)).status, 401);
  }
  const swapped = paymentNotice(123);
  swapped.headers.set('x-request-id', 'different');
  assert.equal((await post(swapped)).status, 401);
  const original = paymentNotice(123);
  const { headers, method } = original;
  const body = await original.text();
  for (const query of [
    '?id=123',
    '?data.id=345',
    '?data.id=123&data.id=123',
    '?data.id=123&id=456',
    '?data.id=123%2Ffoo',
  ]) {
    const r = new Request(original.url.split('?')[0] + query, { method, headers, body });
    assert.equal((await post(r)).status, 401);
  }
  for (const payload of ['{', '{}', body.replace('123', '999'), body.replace('payment', 'order')]) {
    assert.equal(
      (await post(new Request(original.url, { method, headers, body: payload }))).status,
      400,
    );
  }
  assert.equal(api.mock.callCount(), 0);
});

test('approved in the body cannot override API status or substitute another payment', async (t) => {
  const api = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ id: 123, status: 'pending' }),
  );
  const r = paymentNotice(123);
  const signature = r.headers.get('x-signature')!;
  r.headers.set('x-signature', signature.split(',').reverse().join(', '));
  const result = await worker.fetch(
    new Request(r, {
      body: JSON.stringify({ type: 'payment', data: { id: 123 }, status: 'approved' }),
    }),
    env,
  );
  assert.equal(result.status, 200);
  assert.equal((await result.json()).status, 'pending');
  assert.equal(api.mock.callCount(), 1);
  assert.equal((await worker.fetch(paymentNotice(456), env)).status, 502);
});

test('enforces clock drift in both directions without rewriting the signed timestamp', () => {
  const now = 1797520000000;
  for (const ts of [now, now / 1000]) {
    const req = paymentNotice(123, ts);
    for (const delta of [-300000, 0, 300000])
      assert.equal(signedPaymentId(req, testSecret, now + delta), '123');
    for (const delta of [-300001, 300001])
      assert.equal(signedPaymentId(req, testSecret, now + delta), null);
  }
});
