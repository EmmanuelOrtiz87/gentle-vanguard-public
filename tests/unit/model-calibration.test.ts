import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { resolveTargetModel } from '../../src/ml/model-enforcer.js';
import { getFallbackModel } from '../../src/ml/smart-model-router.js';

const registry = JSON.parse(readFileSync('config/model-health-registry.json', 'utf8'));
const preference = JSON.parse(readFileSync('config/model-preference.json', 'utf8'));
const free = 'opencode-zen-C/nemotron-3.5-lightning-free';
const backup = 'opencode-zen-C/big-pickle';
const small = 'opencode-zen-C/mimo-v2.6-flash-free';
const native = 'codex/gpt-6.3-astra';
const preferred = { model: preference.preferredModel, provider: preference.preferredProvider };
test('las rutas predeterminadas siguen el mismo orden gratuito que el selector', () => {
  const router = JSON.parse(readFileSync('config/model-router.json', 'utf8'));
  assert.equal(router.defaults.model, free);
  assert.equal(router.fallback.model, backup);
  assert.equal(registry.routingRules.orchestrator.primary, free);
  assert.equal(registry.routingRules.subagents.default, free);
  assert.equal(preference.substrateModel, native);
});

test('pondera el precio por los tokens pedidos solo entre opciones de pago habilitadas', () => {
  const paid = (input: number, output: number) => ({
    provider: 'demo',
    capabilities: ['tools'],
    contextWindow: 1000,
    costPer1kTokens: { input, output },
  });
  const models = { a: paid(1, 5), b: paid(4, 2) };
  const pick = (inputTokens: number, outputTokens: number, qualified: string[]) =>
    resolveTargetModel(
      { healthy: [], unhealthy: [], qualified },
      preferred,
      { ...registry, models },
      { host: 'opencode', inputTokens, outputTokens },
    ).target?.model;
  assert.equal(pick(800, 100, ['a', 'b']), 'a');
  assert.equal(pick(100, 800, ['a', 'b']), 'b');
  assert.equal(pick(100, 800, []), undefined);
});
const status = { healthy: [small, free], unhealthy: [], qualified: [] as string[] };
const codex = { host: 'codex', nativeModel: native };
const select = (needs: Parameters<typeof resolveTargetModel>[3], disqualified: string[] = []) =>
  resolveTargetModel({ ...status, disqualified }, preferred, registry, needs).target?.model;

test('el plan de Codex queda dentro de su cliente y la cuota vigente prevalece', () => {
  assert.equal(select(codex), native);
  assert.equal(select({ ...codex, host: 'opencode' }), free);
  assert.equal(select(codex, [native]), free);
  assert.equal(select(codex, [native, free]), backup);
  assert.equal(select(codex, [native, free, backup]), small);
  assert.equal(select(codex, [native, free, backup, small]), undefined);
  assert.equal(
    select({ ...codex, capabilities: ['reasoning'] }, [native, free, backup]),
    undefined,
  );
  assert.equal(select({ ...codex, capabilities: ['undeclared'] }), undefined);
});

test('reserva salida, distingue límites de entrada y no inventa ventanas', () => {
  assert.equal(select({ ...codex, inputTokens: 264000, outputTokens: 8000 }), native);
  assert.equal(select({ ...codex, inputTokens: 264001, outputTokens: 8000 }), undefined);
  assert.equal(
    select({ host: 'opencode', inputTokens: 160000, outputTokens: 32000 }, [free]),
    backup,
  );
  assert.equal(
    select({ host: 'opencode', inputTokens: 160001, outputTokens: 32000 }, [free]),
    small,
  );
  assert.equal(
    select({ host: 'opencode', inputTokens: 1, outputTokens: 32001 }, [free]),
    undefined,
  );
  assert.equal(select({ host: 'opencode', inputTokens: -1 }), undefined);
  const missing = structuredClone(registry);
  delete missing.models[free].contextWindow;
  assert.equal(
    resolveTargetModel(status, preferred, missing, { inputTokens: 1, host: 'opencode' }).target
      ?.model,
    backup,
  );
});

test('el modelo local queda al final incluso como preferido o primera alternativa', () => {
  const entry = (tier: string) => ({
    provider: 'demo',
    tier,
    capabilities: ['tools'],
    health: { status: 'available', lastChecked: new Date().toISOString() },
    fallbackChain: [],
  });
  const models = {
    local: entry('local'),
    cloud: entry('free'),
    primary: { ...entry('free'), fallbackChain: ['local'] },
  };
  const options = { ...registry, models, fallbackStrategies: { 'cost-optimized': ['cloud'] } };
  const pick = (disqualified: string[]) =>
    resolveTargetModel(
      { ...status, healthy: ['local', 'cloud'], qualified: ['local'], disqualified },
      { model: 'local', provider: 'demo' },
      options,
    ).target?.model;
  assert.equal(pick([]), 'cloud');
  assert.equal(pick(['cloud']), 'local');
  assert.equal(getFallbackModel('primary', options)?.model, 'cloud');
});

test('la inferencia vigente desempata entre gratuitos y el plan sin verificar no los desplaza', () => {
  const selected = resolveTargetModel({ ...status, qualified: [small] }, preferred, registry, {
    host: 'opencode',
  });
  assert.equal(selected.target?.model, small);
  assert.equal(
    resolveTargetModel({ ...status, qualified: [small] }, preferred, registry, {
      host: 'opencode',
      capabilities: ['reasoning'],
    }).target?.model,
    free,
  );
});
