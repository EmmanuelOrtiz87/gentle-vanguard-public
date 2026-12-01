import assert from 'node:assert/strict';
import test from 'node:test';
import {
  collectRouterModelRefs,
  findDeadRouterModels,
  findDeadFallbackModels,
  healthRegistryKeys,
} from '../../src/ml/model-router-liveness.js';

// Regresión 2026-11-27 (clase modelo/registro-stale-sin-enforcement, 2ª
// ocurrencia del período): glm-5.3-flash-free deprecado upstream 18-11 vivió
// 9+ días en defaults.model + 30 agentBindings sin que ningún check lo viera.

const REGISTRY = new Set([
  'ollama/qwen3-14b-32k',
  'opencode-zen-C/mimo-v2.6-flash-free',
  'codex/gpt-6.1-sol',
  'codex/gpt-5.6-luna',
]);

test('detecta modelo muerto en defaults + fallback + agentBindings', () => {
  const router = {
    defaults: { model: 'opencode-zen-C/glm-5.3-flash-free' },
    fallback: { model: 'ollama/qwen3-14b-32k' },
    agentBindings: {
      BA: { model: 'opencode-zen-C/glm-5.3-flash-free' },
      DEV: { model: 'ollama/qwen3-14b-32k' },
    },
    modelLevels: { fastCheap: { examples: ['opencode-zen-C/mimo-v2.6-flash-free'] } },
  };
  const report = findDeadRouterModels(router, REGISTRY);
  assert.deepEqual(report.operational, [
    'ollama/qwen3-14b-32k',
    'opencode-zen-C/glm-5.3-flash-free',
  ]);
  assert.deepEqual(report.deadOperational, ['opencode-zen-C/glm-5.3-flash-free']);
  assert.equal(report.ok, false);
  assert.deepEqual(report.staleExamples, []);
});

test('examples de modelLevels son informativos (no fallan), operativos sí', () => {
  const router = {
    defaults: { model: 'ollama/qwen3-14b-32k' },
    fallback: { model: 'ollama/qwen3-14b-32k' },
    agentBindings: {},
    modelLevels: { strongReasoning: { examples: ['codex/gpt-6.1-sol'] } },
  };
  const report = findDeadRouterModels(router, REGISTRY);
  assert.equal(report.ok, true);
  assert.deepEqual(report.examples, ['codex/gpt-6.1-sol']);
  assert.deepEqual(report.staleExamples, []);
});

test('examples stale se reportan sin tumbar el ok operativo', () => {
  const router = {
    defaults: { model: 'ollama/qwen3-14b-32k' },
    agentBindings: {},
    modelLevels: { strongReview: { examples: ['opencode-zen-C/glm-5.3'] } },
  };
  const report = findDeadRouterModels(router, REGISTRY);
  assert.equal(report.ok, true);
  assert.deepEqual(report.staleExamples, ['opencode-zen-C/glm-5.3']);
});

test('colecciona primarios y cadenas de model-fallback.json', () => {
  const fallback = {
    agentFallbacks: {
      ORCHESTRATOR: {
        primary: 'opencode-zen-C/big-pickle',
        chain: [
          'opencode-zen-C/nemotron-3.5-lightning-free',
          'opencode-zen-C/mimo-v2.6-flash-free',
          'ollama/qwen3-14b-32k',
        ],
      },
      BA: { primary: 'opencode-zen-C/big-pickle' },
    },
  };
  const report = findDeadFallbackModels(fallback, new Set(['ollama/qwen3-14b-32k']));
  assert.deepEqual(report.referenced, [
    'ollama/qwen3-14b-32k',
    'opencode-zen-C/big-pickle',
    'opencode-zen-C/mimo-v2.6-flash-free',
    'opencode-zen-C/nemotron-3.5-lightning-free',
  ]);
  assert.deepEqual(report.dead, [
    'opencode-zen-C/big-pickle',
    'opencode-zen-C/mimo-v2.6-flash-free',
    'opencode-zen-C/nemotron-3.5-lightning-free',
  ]);
  assert.equal(report.ok, false);
});

test('healthRegistryKeys tolera envuelto (models) y plano e incluye ids bare', () => {
  // El registro mezcla ids provider/model con ids bare legítimos
  // (gpt-5.6-luna, kimi-2-5, claude-haiku-4-5): el filtro por slash
  // inventaba muerto al substrate canon de model-preference.json.
  const envuelto = healthRegistryKeys({ models: { 'a/b': {}, 'gpt-5.6-luna': {} } });
  assert.deepEqual([...envuelto].sort(), ['a/b', 'gpt-5.6-luna']);
  const plano = healthRegistryKeys({ 'c/d': {}, 'kimi-2-5': {} });
  assert.deepEqual([...plano].sort(), ['c/d', 'kimi-2-5']);
});

test('collectRouterModelRefs ignora bindings sin model y recorta espacios', () => {
  const { operational } = collectRouterModelRefs({
    defaults: { model: ' a/b ' },
    agentBindings: { X: { model: 'c/d' }, Y: {} },
  });
  assert.deepEqual(operational, ['a/b', 'c/d']);
});
