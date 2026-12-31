import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { loadOpenCodeConfig } from '../../src/ml/opencode-provider-config.js';

test('native disabled provider policy filters host catalogs without modifying credentials', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gv-provider-inventory-'));
  try {
    const path = join(dir, 'config.json');
    const provider = Object.fromEntries(
      [
        'Dify',
        'littellmott-nuevo',
        'openrouter',
        'tokenrouter',
        'ollama',
        'host-disabled',
        'cloud-active',
      ].map((id) => [id, { options: { apiKey: 'test-fixture' } }]),
    );
    const source = JSON.stringify({ provider, disabled_providers: ['host-disabled'] });
    writeFileSync(path, source);
    const config = loadOpenCodeConfig(path)!;
    assert.deepEqual(Object.keys(config.provider!), ['ollama', 'cloud-active']);
    assert.equal(config.provider!['cloud-active'].options?.apiKey, 'test-fixture');
    assert.equal(readFileSync(path, 'utf8'), source);
    writeFileSync(path, JSON.stringify({ provider, disabled_providers: ['ollama'] }));
    assert.equal(loadOpenCodeConfig(path)?.provider?.ollama, undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('repo fleet inherits session model without individual provider or model pins', () => {
  const config = JSON.parse(readFileSync('opencode.json', 'utf8'));
  for (const [name, agent] of Object.entries(config.agent) as [string, Record<string, unknown>][]) {
    assert.equal(agent.model, undefined, `${name} model pin`);
    assert.equal(agent.provider, undefined, `${name} provider pin`);
  }
});
