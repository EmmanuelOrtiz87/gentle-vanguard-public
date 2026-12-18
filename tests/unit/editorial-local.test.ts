import { test } from 'node:test';
import assert from 'node:assert/strict';
import { probePreservesFacts, LOCAL_EDITORIAL_MODEL } from '../../src/agents/editorial-local.ts';
import { complete } from '../../src/agents/editorial-provider.ts';
import { registryFallbacks } from '../../src/agents/editorial-agent.ts';

test('La prueba editorial distingue el identificador del marcador', () => {
  const text = 'Factura 123 del 2026-11-19 por 12,5 EUR [[123456]]';
  assert.ok(probePreservesFacts(text));
  for (const data of ['123', '2026-11-19', '12,5 EUR', '[[123456]]'])
    assert.equal(probePreservesFacts(text.replace(data, '')), false);
});
test('El proveedor editorial local bloquea otros destinos antes de iniciar el cliente', async () => {
  assert.ok(registryFallbacks().includes(LOCAL_EDITORIAL_MODEL));
  const old = process.env.GV_EDITORIAL_LOCAL_ONLY;
  process.env.GV_EDITORIAL_LOCAL_ONLY = '1';
  try {
    for (const model of ['gpt-test', 'ollama/other:cloud'])
      await assert.rejects(complete(model, undefined, 0, '', ''), /fuera del alcance local/);
  } finally {
    if (old === undefined) delete process.env.GV_EDITORIAL_LOCAL_ONLY;
    else process.env.GV_EDITORIAL_LOCAL_ONLY = old;
  }
});
