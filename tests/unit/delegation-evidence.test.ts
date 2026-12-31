import {
  localModelEvidence,
  summarizeLocalProbe,
} from '../../src/orchestration/local-model-evidence.js';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { complete } from '../../src/agents/editorial-provider.js';
import { LOCAL_EDITORIAL_MODEL as model } from '../../src/agents/editorial-local.js';
import { delegationEvidence } from '../../src/orchestration/route-and-delegate.js';
test('Ollama only attests matching assistant output without changing legacy text', async (t) => {
  for (const responseModel of [model.slice(7), 'other', null]) {
    const seen: string[] = [];
    const mock = t.mock.method(globalThis, 'fetch', async (url: string) =>
      Response.json(
        url.endsWith('/show')
          ? { details: { parameter_size: '7B' } }
          : {
              model: responseModel,
              done: true,
              done_reason: 'stop',
              message: { role: 'assistant', content: 'ok' },
            },
      ),
    );
    try {
      assert.equal(
        await complete(model, undefined, 0, 'test', 'test', 'json', 5000, (name) =>
          seen.push(name),
        ),
        'ok',
      );
      assert.deepEqual(seen, responseModel === model.slice(7) ? [model] : []);
    } finally {
      mock.mock.restore();
    }
  }
});
test('fallback attribution requires a successful delegation and matching inference evidence', () => {
  const result = { model: 'configured', success: true, llmCalled: true };
  const agent = { model, observedModel: model, llmCalled: true };
  assert.deepEqual(delegationEvidence(result, agent), {
    requestedModel: 'configured',
    reportedModel: model,
    observedModel: model,
    inference: 'provider-confirmed',
  });
  for (const invalid of [
    { ...agent, observedModel: 'other' },
    { ...agent, llmCalled: false },
    undefined,
  ])
    assert.equal(delegationEvidence(result, invalid).observedModel, null);
  assert.equal(delegationEvidence({ ...result, success: false }, agent).observedModel, null);
  assert.equal(delegationEvidence({ ...result, llmCalled: false }, agent).observedModel, null);
});

test('local model evidence counts omissions separately and never trusts supplied totals', () => {
  const now = Date.now();
  const generatedAt = new Date(now - 120000).toISOString();
  const attempts = Array.from({ length: 4 }, (_, index) =>
    (['plain', 'schema', 'extract'] as const).map((mode) => ({
      index,
      mode,
      state: mode === 'plain' ? 'invalid-json' : 'verified',
    })),
  ).flat();
  const report = {
    model: model.slice(7),
    generatedAt,
    attempts,
    summary: 'private',
    allVerified: true,
  };
  const result = summarizeLocalProbe(report, now)!;
  assert.equal(result.verified, 8);
  assert.equal(result.ageSeconds, 120);
  assert.equal(result.attempted, 12);
  assert.deepEqual(
    result.byMode.map((r) => r.verified),
    [0, 4, 4],
  );
  assert.doesNotMatch(JSON.stringify(result), /private/);
  for (const change of [
    { generatedAt: new Date(now + 1).toISOString() },
    { generatedAt: new Date(now - 8 * 86400000).toISOString() },
    { model: 'lfm24:latest' },
    { attempts: attempts.slice(1) },
    { attempts: [attempts[1], ...attempts.slice(1)] },
  ]) {
    assert.equal(summarizeLocalProbe({ ...report, ...change }, now), undefined);
  }
  attempts[0].state = 'skipped';
  assert.equal(summarizeLocalProbe(report, now), undefined);
  attempts[0].state = 'unavailable';
  for (const a of attempts.slice(1)) a.state = 'skipped';
  const blocked = summarizeLocalProbe(report, now)!;
  assert.equal(blocked.attempted, 1);
  assert.equal(blocked.skipped, 11);
  assert.equal(blocked.verified, 0);
});

test('latest valid diagnostic only for confirmed local Qwen, independent of file order', () => {
  const root = mkdtempSync(join(tmpdir(), 'gv-probe-snapshot-'));
  try {
    const dir = join(root, '.runtime', 'local-reliability');
    mkdirSync(dir, { recursive: true });
    const write = (data: string) => writeFileSync(join(dir, randomUUID() + '.json'), data);
    const now = Date.now();
    const attempts = Array.from({ length: 4 }, (_, index) =>
      ['plain', 'schema', 'extract'].map((mode) => ({ index, mode, state: 'verified' })),
    ).flat();
    for (const age of [10, 120])
      write(
        JSON.stringify({
          model: model.slice(7),
          generatedAt: new Date(now - 1000 * age).toISOString(),
          attempts,
        }),
      );
    write('{');
    assert.equal(localModelEvidence(model, root, now)?.ageSeconds, 10);
    for (const name of [null, 'ollama/lfm24:latest', 'remote/qwen2.5-coder:7b'])
      assert.equal(localModelEvidence(name, root, now), undefined);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
