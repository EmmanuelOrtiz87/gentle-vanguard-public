import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  buildModelChain,
  getConfiguredAgentModelIds,
  getDefaultModelIds,
  parseDelegationResult,
  previewDelegation,
} from '../../src/orchestration/intelligent-delegator.js';

test('preview reports a candidate without claiming dispatch or inferred reasoning effort', () => {
  assert.throws(() => previewDelegation(' '), /Missing agent/);
  const plan = previewDelegation('DEV');
  assert.equal(plan.dispatched, false);
  assert.equal(plan.effort, null);
  assert.equal(plan.firstCandidate, plan.detected);
  assert.ok(plan.candidates > 0);
});

test('active session model wins over stale probe failures and removed learned models', () => {
  const state: Parameters<typeof buildModelChain>[1] = {
    version: '1',
    lastUpdated: new Date().toISOString(),
    lastWorkingModel: 'ollama/qwen3-14b-32k',
    modelAvailability: {},
    agentModelPreferences: { DEV: 'claude-haiku-4-5' },
    metrics: {
      totalDelegations: 0,
      successfulDelegations: 0,
      fallbackCount: 0,
      averageAttempts: 0,
    },
  };
  const active = 'host-session/active-model';
  state.modelAvailability[active] = {
    status: 'unavailable',
    lastChecked: new Date().toISOString(),
    consecutiveErrors: 1,
  };
  const chain = buildModelChain({ agent: 'DEV', task: 'verify inheritance' }, state, active);
  assert.equal(chain[0], active);
  assert.ok(!chain.includes(state.lastWorkingModel!));
  assert.ok(!chain.includes('claude-haiku-4-5'));
});

test('delegator fallback chain is unique and derived from the canonical model registry', () => {
  const registry = JSON.parse(readFileSync('config/model-health-registry.json', 'utf8'));
  const primary = registry.routingRules.orchestrator.primary as string;
  const fallback = registry.models[primary].fallbackChain as string[];
  const expected = [...new Set([primary, ...fallback])];
  const actual = getDefaultModelIds();

  assert.deepEqual(actual, expected);
  assert.equal(new Set(actual).size, actual.length);
  for (const model of actual) assert.ok(registry.models[model], `${model} must exist in registry`);
  for (const model of getConfiguredAgentModelIds()) {
    assert.ok(
      actual.includes(model),
      `agent preference ${model} must be in the canonical fallback chain`,
    );
  }
});

test('a declared helper failure is not trusted as success from exit code 0', () => {
  const stdout = [
    'banner',
    '=== Delegation Result ===',
    JSON.stringify({
      success: false,
      error:
        'Native helper prepared a template/plan; phase execution requires the active host agent',
      executionKind: 'deterministic-domain-analysis',
      llmCalled: false,
    }),
    '',
  ].join('\n');
  const parsed = parseDelegationResult(stdout);
  assert.equal(parsed?.success, false);
  assert.equal(parsed?.llmCalled, false);
  assert.match(parsed?.error ?? '', /host agent/);
  assert.equal(parseDelegationResult('no structured result'), null);
});
