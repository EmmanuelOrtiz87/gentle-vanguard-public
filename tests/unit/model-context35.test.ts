import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveTargetModel, type CandidateDecision } from '../../src/ml/model-enforcer.js';
import { readJsonOrThrow } from '../../src/core/json-io.js';
const registry = readJsonOrThrow<Parameters<typeof resolveTargetModel>[2]>(
  'config/model-health-registry.json',
);
for (const [model, limit] of [
  ['codex/gpt-6.1-sol', 272000],
  ['codex/gpt-5.6-luna', 200000],
  ['gpt-5.6-luna', 200000],
] as const) {
  test(model + ' conservative boundary and diagnostic', () => {
    function check(inputTokens: number, outputTokens: number, limited = false, host = 'codex') {
      const rows: CandidateDecision[] = [];
      const result = resolveTargetModel(
        {
          healthy: [],
          unhealthy: [],
          qualified: [],
          disqualified: limited ? [model] : [],
          quotaFailures: limited ? [model] : [],
        },
        { model, provider: 'codex' },
        registry,
        { inputTokens, outputTokens, host, nativeModel: model },
        rows,
      );
      assert.equal(rows.length, Object.keys(registry.models).length);
      assert.equal(rows.find((x) => x.reason === 'selected')?.id, result.target?.model);
      assert.equal(rows.find((x) => x.id === 'lm-studio/prism-ml/bonsai-27b')?.reason, 'tools');
      const r = rows.find((x) => x.id === model)!;
      assert.equal(r.window, limit);
      return r.reason;
    }
    assert.equal(check(0, 0), 'selected');
    assert.equal(check(limit - 1, 1), 'selected');
    assert.equal(check(limit, 1), 'budget');
    assert.equal(check(1, 1, true), 'quota');
    assert.equal(check(1, 1, false, 'opencode'), 'host');
  });
}

test('OpenCode Go bounds output and total while Bonsai stays ineligible', () => {
  const model = 'opencode-go/gpt-5.6-luna';
  const bonsai = 'lm-studio/prism-ml/bonsai-27b';
  function check(inputTokens: number, outputTokens: number) {
    const rows: CandidateDecision[] = [];
    const result = resolveTargetModel(
      { healthy: [model, bonsai], unhealthy: [], qualified: [model, bonsai] },
      { model, provider: 'opencode-go' },
      registry,
      { inputTokens, outputTokens, host: 'opencode', nativeModel: model },
      rows,
    );
    assert.equal(rows.length, 9);
    assert.ok(rows.every((x) => x.window !== null));
    assert.equal(rows.find((x) => x.id === bonsai)?.window, 32768);
    assert.equal(rows.find((x) => x.id === bonsai)?.reason, 'tools');
    assert.notEqual(result.target?.model, bonsai);
    const go = rows.find((x) => x.id === model)!;
    assert.equal(go.window, 200000);
    assert.equal(go.reason === 'selected', result.target?.model === model);
    return go.reason;
  }
  assert.equal(check(0, 0), 'selected');
  assert.equal(check(200000, 0), 'selected');
  assert.equal(check(72000, 128000), 'selected');
  assert.equal(check(72001, 128000), 'budget');
  assert.equal(check(0, 128001), 'budget');
});
