import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkAcademyBridge } from './academy-bridge-health.js';

const ready = { ok: true, products: 89, hasToken: true, hasPublicKey: true, reader: true };

test('mp:check consulta directamente Academy sin requerir URL en el historial de Wrangler', async () => {
  const result = await checkAcademyBridge(async (url, options) => {
    assert.equal(url, 'https://gv-mp-bridge.gentlevanguard.workers.dev/api/mp/health');
    assert.equal(options?.method ?? 'GET', 'GET');
    assert.equal(options?.redirect, 'manual');
    assert.ok(options?.signal);
    return Response.json(ready);
  });
  assert.ok(result.ok);
  assert.match(result.message, /HTTP 200 .*89 productos/);
});

for (const status of [302, 404, 503]) {
  test('mp:check informa HTTP ' + status + ' sin deducir el estado del despliegue', async () => {
    const result = await checkAcademyBridge(async () => new Response(null, { status }));
    assert.equal(result.ok, false);
    assert.ok(result.message.endsWith('HTTP ' + status));
  });
}

test('mp:check rechaza HTML, catálogo vacío y servicio degradado aunque reciba HTTP 200', async () => {
  for (const body of ['<html>', 'null', '{"ok":true}', JSON.stringify({ ...ready, products: 0 })]) {
    assert.equal((await checkAcademyBridge(async () => new Response(body))).ok, false);
  }
  for (const field of ['ok', 'hasToken', 'hasPublicKey', 'reader']) {
    const result = await checkAcademyBridge(async () =>
      Response.json({ ...ready, [field]: false }),
    );
    assert.equal(result.ok, false);
  }
});

test('mp:check distingue un timeout de una respuesta HTTP', async () => {
  const result = await checkAcademyBridge(async () => {
    throw new DOMException('timeout', 'TimeoutError');
  });
  assert.equal(result.ok, false);
  assert.match(result.message, /sin respuesta .*TimeoutError/);
});
