import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { isHealthCacheFresh } from '../../src/ml/model-health-freshness.js';

test('health expires after five minutes and rejects bad clocks and calendar dates', () => {
  const now = Date.parse('2026-03-02T00:00:00Z');
  const fresh = (lastChecked: string | null) => isHealthCacheFresh({ lastChecked }, now);
  assert.ok(fresh('2026-03-01T23:55:00Z'));
  assert.ok(fresh('2026-03-01T21:00:00-03:00'));
  for (const stamp of [
    null,
    'invalid',
    '2026-02-30T00:00:00Z',
    '2026-03-02T00:00:00.001Z',
    '2026-03-01T23:54:59.999Z',
  ])
    assert.equal(fresh(stamp), false);
  assert.equal(isHealthCacheFresh(undefined), false);
});

test('quota fallback skips expired providers and stops without a fresh alternative', async () => {
  const root = mkdtempSync(join(tmpdir(), 'gv-fallback-'));
  const original = process.cwd();
  try {
    mkdirSync(join(root, 'config'));
    process.chdir(root);
    const runtime = await import('../../src/ml/model-fallback-runtime.js');
    const entry = (stamp: string) => ({
      provider: 'ollama',
      capabilities: ['tools'],
      health: { status: 'available', lastChecked: stamp },
    });
    const save = (stamp: string) =>
      writeFileSync(
        join(root, 'config/model-health-registry.json'),
        JSON.stringify({
          models: {
            primary: { fallbackChain: ['old', 'second'] },
            old: entry('2000-01-01T00:00:00Z'),
            second: entry(stamp),
          },
          routingRules: { orchestrator: { primary: 'primary' }, subagents: { default: 'old' } },
          errorPatterns: { quotaExceeded: ['quota exceeded'] },
        }),
      );
    save('invalid');
    assert.ok(runtime.isQuotaExceeded('Quota exceeded'));
    assert.equal(runtime.getNextAvailableModel('primary'), null);
    save(new Date().toISOString());
    const previous = runtime.getCurrentModel();
    assert.equal(previous, 'primary');
    const next = runtime.getNextAvailableModel(previous);
    assert.equal(next, 'second');
    assert.ok(runtime.switchActiveModel(next, 'synthetic quota exceeded'));
    assert.equal(runtime.getCurrentModel(), next);
    assert.ok(runtime.switchActiveModel(previous, 'synthetic recovery') === false);
    assert.equal(runtime.getCurrentModel(), next);
    // A provider becomes eligible again only after a fresh probe.
    writeFileSync(
      join(root, 'config/model-health-registry.json'),
      JSON.stringify({
        models: {
          primary: entry(new Date().toISOString()),
          second: { ...entry(new Date().toISOString()), fallbackChain: ['primary'] },
        },
        routingRules: { orchestrator: { primary: previous }, subagents: { default: previous } },
      }),
    );
    const recovered = runtime.getNextAvailableModel(next);
    assert.equal(recovered, previous);
    assert.ok(runtime.switchActiveModel(recovered, 'synthetic recovery'));
    assert.equal(runtime.getCurrentModel(), previous);
  } finally {
    process.chdir(original);
    rmSync(root, { recursive: true, force: true });
  }
});
