import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test, type TestContext } from 'node:test';
import worker from './worker.js';
import catalog from './catalog.json';
import { rateUrl, quoteFrom } from './bcra.js';

// Only the external payment boundary is mocked: no real credentials or requests.
const pricing = JSON.parse(
  readFileSync(new URL('../../apps/academy-web/data/store/pricing.json', import.meta.url), 'utf8'),
) as { products: Record<string, { price: number }> };
const manual = JSON.parse(
  readFileSync(new URL('../../apps/academy-web/data/ebooks/manual-ia-docentes/ebook.json', import.meta.url), 'utf8'),
) as { id: string; title: string; priceTier: string };

function checkout(t: TestContext) {
  const date = new Date(Date.now() - 86400000).toISOString().slice(0,10);
  const usd = pricing.products[manual.priceTier].price;
  const payloads: Array<{ items: Array<{ title: string; unit_price: number; currency_id: string }> }> = [];
  t.mock.method(globalThis, 'fetch', async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    if(String(input)===rateUrl) return Response.json({status:200,results:[{idVariable:4,detalle:[{fecha:date,valor:1646.68}]}]});
    assert.equal(String(input), 'https://api.mercadopago.com/checkout/preferences');
    payloads.push(JSON.parse(String(init?.body)));
    return Response.json({ id: 'test-preference', init_point: 'https://mp.invalid/test-checkout' });
  });
  const valid = {
    slug: manual.id,
    tier: manual.priceTier,
    title: manual.title,
    unitPrice: pricing.products[manual.priceTier].price,
    currency: 'USD',
    catalogRevision: catalog.revision,
    quote: {date,usd,ars:usd*164668/100,rate:1646.68},
  };
  return {
    valid,
    payloads,
    request: (body: object) => worker.fetch(new Request('https://bridge.invalid/api/mp/preference', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }), { MP_ACCESS_TOKEN: 'TEST-CATALOG-ONLY', SALES_KV:{
      async get(){return null;},async put(){},async delete(){},async list(){return {keys:[]};},
    } }),
  };
}

async function assertRejected(response: Response, payloads: unknown[]) {
  assert.ok(response.status >= 400 && response.status < 500,
    `invalid checkout must return a client error; got ${response.status}`);
  assert.equal((await response.json() as { ok: boolean }).ok, false);
  assert.equal(payloads.length, 0, 'invalid purchases must never create a payment preference');
}

test('catalog checkout accepts an available product at its catalog USD price', async (t) => {
  const { request, valid, payloads } = checkout(t);
  const response = await request(valid);
  assert.equal(response.status, 200);
  assert.equal(payloads.length, 1);
  assert.equal(payloads[0].items[0].unit_price, valid.quote.ars);
  assert.equal(payloads[0].items[0].currency_id, 'ARS');
});

test('no preference without matching confirmation, rate and revision', async (t) => {
  const { request, valid, payloads } = checkout(t);
  for(const quote of [undefined,{...valid.quote,ars:1},{...valid.quote,rate:1},{...valid.quote,date:'2001-01-01'}]){
    await assertRejected(await request({...valid,quote}),payloads);
  }
  await assertRejected(await request({...valid,catalogRevision:'old'}),payloads);
});

test('BCRA rejects invalid, future, stale or wholesale data, allows long weekends', () => {
  const now=Date.parse('2026-12-17T02:59:00Z');
  const read=(fecha:string,valor=1646.68,idVariable=4)=>quoteFrom({status:200,results:[{idVariable,detalle:[{fecha,valor}]}]},80,now);
  assert.equal(read('2026-12-11').ars,131734.4);
  for(const date of ['2026-12-10','2026-12-17','2026-02-31','']) assert.throws(()=>read(date));
  for(const rate of [0,NaN,-12,Infinity]) assert.throws(()=>read('2026-12-16',rate));
  assert.throws(()=>read('2026-12-16',1620.61,5));
});

test('catalog checkout rejects a manipulated positive price before contacting MercadoPago', async (t) => {
  const { request, valid, payloads } = checkout(t);
  await assertRejected(await request({ ...valid, unitPrice: 0.01 }), payloads);
});

test('catalog checkout rejects a product slug that does not exist', async (t) => {
  const { request, valid, payloads } = checkout(t);
  await assertRejected(await request({ ...valid, slug: 'nonexistent-product-regression' }), payloads);
});

test('catalog checkout requires product identity instead of accepting an arbitrary tier', async (t) => {
  const { request, valid, payloads } = checkout(t);
  const withoutSlug = Object.fromEntries(Object.entries(valid).filter(([key]) => key !== 'slug'));
  await assertRejected(await request(withoutSlug), payloads);
});

test('catalog checkout rejects a tier and price belonging to a different product category', async (t) => {
  const { request, valid, payloads } = checkout(t);
  await assertRejected(await request({
    ...valid, tier: 'ebook-micro', unitPrice: pricing.products['ebook-micro'].price,
  }), payloads);
});

test('catalog checkout rejects the retired reference-only ia-docentes basic toolkit', async (t) => {
  const { request, payloads } = checkout(t);
  await assertRejected(await request({
    slug: 'ia-docentes', tier: 'toolkit', title: 'IA para Docentes',
    unitPrice: pricing.products.toolkit.price, currency: 'USD',
  }), payloads);
});

test('catalog checkout rejects quote-only services from self-service payment', async (t) => {
  const { request, payloads } = checkout(t);
  await assertRejected(await request({
    slug: 'program-custom', tier: 'program-custom', title: 'Programa Personalizado',
    unitPrice: pricing.products['program-custom'].price, currency: 'USD',
  }), payloads);
});

test('catalog checkout rejects ARS amounts and client exchange rates without a server quote', async (t) => {
  const { request, valid, payloads } = checkout(t);
  await assertRejected(await request({
    ...valid, currency: 'ARS', unitPrice: valid.unitPrice * 1000, exchangeRate: 1000,
  }), payloads);
});

test('catalog checkout rejects unsupported payment currencies', async (t) => {
  const { request, valid, payloads } = checkout(t);
  await assertRejected(await request({ ...valid, currency: 'XXX' }), payloads);
});

test('catalog checkout uses the server product title instead of untrusted client marketing', async (t) => {
  const { request, valid, payloads } = checkout(t);
  const response = await request({ ...valid, title: 'Official accredited certification guaranteed' });
  assert.equal(response.status, 200);
  assert.equal(payloads[0].items[0].title, manual.title);
});
