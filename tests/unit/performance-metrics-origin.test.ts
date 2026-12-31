import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { startServer } from '../../src/monitor/performance-metrics-collector.ts';

test('metrics binds only loopback and restricts browser origins before collection', async (t) => {
  const server = startServer(0);
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  assert.equal(address.address, '127.0.0.1');
  const url = `http://127.0.0.1:${address.port}`;
  const native = await fetch(url);
  assert.equal(native.status, 200);
  assert.equal(native.headers.get('access-control-allow-origin'), null);
  for (const origin of [url, `http://localhost:${address.port}`]) {
    const response = await fetch(url, { headers: { origin } });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('access-control-allow-origin'), origin);
    assert.equal(response.headers.get('vary'), 'Origin');
    const preflight = await fetch(url, {
      method: 'OPTIONS',
      headers: { origin, 'access-control-request-method': 'GET' },
    });
    assert.equal(preflight.status, 204);
  }
  for (const origin of ['null', 'http://localhost:4791', 'https://example.invalid']) {
    for (const method of ['GET', 'OPTIONS']) {
      const response = await fetch(url, { method, headers: { origin } });
      assert.equal(response.status, 403);
      assert.equal(response.headers.get('access-control-allow-origin'), null);
    }
  }
});
