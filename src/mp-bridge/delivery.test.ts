import test from 'node:test';
import assert from 'node:assert/strict';
import worker from './worker.js';
import { proof } from './delivery.js';

test('private download requires same order, approved ARS, unrefunded payment and proof', async (t) => {
  const ref = 'gv_course-base_automatizacion-ia_' + Date.now() + '_ars1234567890123456';
  const key = 'test-only';
  const grant = proof(key, ref);
  const payment = {
    id: 789,
    external_reference: ref,
    status: 'approved',
    transaction_amount: 82334,
    currency_id: 'ARS',
    transaction_amount_refunded: 0,
  };
  let reads = 0;
  t.mock.method(globalThis, 'fetch', async () => Response.json(payment));
  const env = {
    SALES_POLL_SECRET: key,
    MP_ACCESS_TOKEN: 'fake',
    SALES_KV: {
      async get(k: string) {
        return k === 'fx:' + ref
          ? JSON.stringify({ usd: 50, ars: 82334 })
          : k === 'paid:' + ref
            ? '789'
            : null;
      },
      async list() {
        return { keys: [] };
      },
      async delete() {},
      async put() {},
    },
    READER: {
      async fetch(r: Request) {
        reads++;
        assert.equal(new URL(r.url).pathname, '/course-base-automatizacion-ia.bin');
        return new Response('fixture');
      },
    },
  };
  const run = (token = grant, order = ref) =>
    worker.fetch(
      new Request('https://test.invalid/api/mp/download', {
        method: 'POST',
        body: JSON.stringify({ ref: order, proof: token }),
      }),
      env,
    );
  assert.equal(
    (await worker.fetch(new Request('https://test.invalid/course-base-automatizacion-ia.bin'), env))
      .status,
    404,
  );
  assert.equal((await run('')).status, 403);
  assert.equal((await run(grant, ref.replace('automatizacion', 'gobernanza'))).status, 403);
  const old = ref.replace(/_\d{13}_/, '_1700000000000_');
  assert.equal((await run(proof(key, old), old)).status, 410);
  const valid = { ...payment };
  for (const bad of [
    { status: 'pending' },
    { transaction_amount: 1 },
    { currency_id: 'USD' },
    { transaction_amount_refunded: 1 },
    { external_reference: 'other' },
    { id: 2 },
  ]) {
    Object.assign(payment, valid, bad);
    assert.equal((await run()).status, 409);
  }
  assert.equal(reads, 0);
  Object.assign(payment, valid);
  const res = await run();
  assert.equal(res.status, 200);
  assert.equal(await res.text(), 'fixture');
  assert.match(res.headers.get('Cache-Control')!, /no-store/);
});
