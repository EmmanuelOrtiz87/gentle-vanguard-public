import assert from 'node:assert/strict';
import test from 'node:test';
import {
  inferenceVerdictFor,
  evaluateInferenceEntry,
} from '../../src/ml/model-inference-evidence.js';
import { externalDiagnostic, verdictOf } from '../../src/tools/model-inference-probe.js';

const now = Date.now();
const at = new Date(now - 60_000).toISOString();

const file = {
  version: 1,
  generatedAt: at,
  ttlSeconds: 900,
  targets: [],
  results: {
    'opencode-go-A/gpt-5.6-luna': {
      status: 'SUBSCRIPTION_REQUIRED' as const,
      responded: true,
      quota: true,
      checkedAt: at,
    },
    'opencode-zen-C/big-pickle': {
      status: 'USAGE_LIMIT' as const,
      responded: true,
      quota: true,
      checkedAt: at,
    },
  },
};

test('la evidencia de un provider no descalifica un modelo homónimo de otro provider', () => {
  // Regresión 2026-11-26: el substrate Codex (`gpt-5.6-luna` por suscripción
  // CLI) quedaba descalificado por la evidencia HTTP de opencode-go, que exige
  // suscripción Go — un provider distinto con el mismo ultimo segmento.
  assert.equal(inferenceVerdictFor(file, 'gpt-5.6-luna', now), 'UNKNOWN');
  assert.equal(inferenceVerdictFor(file, 'opencode-go/gpt-5.6-luna', now), 'FAIL');
  assert.equal(inferenceVerdictFor(file, 'opencode-zen-C/big-pickle', now), 'FAIL');
});

// Regresión 2026-11-27: el modelo activo puede vivir en un substrate host CLI
// (codex/zcode/...) fuera del HTTP de OpenCode. El probe lo clasifica
// EXTERNAL_SUBSTRATE (responded:false por diseño) y el veredicto debe ser PASS
// fresco / UNKNOWN vencido — no UNKNOWN eterno (streak exit=2 de ~21 h).
const external = {
  version: 1,
  generatedAt: at,
  ttlSeconds: 900,
  targets: ['codex/gpt-5.6-luna'],
  results: {
    'codex/gpt-5.6-luna': {
      status: 'EXTERNAL_SUBSTRATE' as const,
      responded: false,
      quota: false,
      checkedAt: at,
    },
  },
};

const externalStale = {
  ...external,
  results: {
    'codex/gpt-5.6-luna': {
      status: 'EXTERNAL_SUBSTRATE' as const,
      responded: false,
      quota: false,
      checkedAt: new Date(now - 3600_000).toISOString(),
    },
  },
};

test('external diagnostics never infer an HTTP response or refresh stale evidence', () => {
  const entry = external.results['codex/gpt-5.6-luna'];
  assert.deepEqual(externalDiagnostic('codex', entry, 900, now), {
    classification: 'fresh',
    inferenceMeasured: false,
    localRefresh: false,
  });
  assert.equal(externalDiagnostic('codex', entry, 900, now + 901000)?.classification, 'expired');
  assert.equal(
    externalDiagnostic('codex', entry, 900, Date.parse(at) - 1)?.classification,
    'invalid',
  );
  assert.equal(externalDiagnostic('codex', undefined)?.classification, 'missing');
  assert.equal(externalDiagnostic('ollama', undefined), undefined);
  assert.equal(externalDiagnostic('codex', { ...entry, status: 'OK', responded: true }), undefined);
});

test('EXTERNAL_SUBSTRATE fresco acredita servicio del host CLI (PASS)', () => {
  assert.equal(evaluateInferenceEntry(external.results['codex/gpt-5.6-luna'], 900, now), 'PASS');
  assert.equal(inferenceVerdictFor(external, 'codex/gpt-5.6-luna', now), 'PASS');
});

test('EXTERNAL_SUBSTRATE vencido vuelve a UNKNOWN (sin evidencia fresca no hay PASS)', () => {
  assert.equal(inferenceVerdictFor(externalStale, 'codex/gpt-5.6-luna', now), 'UNKNOWN');
});

test('verdictOf: substrate externo alcanza el PASS con degraded, cuota real sigue FAIL', () => {
  // Regresión 2026-11-27: solo el target del modelo activo (substrate codex) —
  // antes caía en el balde UNKNOWN del veredicto agregado.
  const soloExternal = verdictOf([{ status: 'EXTERNAL_SUBSTRATE', responded: false }]);
  assert.equal(soloExternal.verdict, 'PASS');
  assert.equal(soloExternal.degraded, true);
  assert.equal(soloExternal.okTargets, 1);

  // Mezcla: local OK + activo en host CLI = PASS degradado.
  const mixto = verdictOf([
    { status: 'OK', responded: true },
    { status: 'EXTERNAL_SUBSTRATE', responded: false },
  ]);
  assert.equal(mixto.verdict, 'PASS');
  assert.equal(mixto.degraded, true);

  // Cuota real de modelos HTTP (free tier agotado) sigue siendo FAIL.
  const cuota = verdictOf([{ status: 'USAGE_LIMIT', responded: true, quota: true } as never]);
  assert.equal(cuota.verdict, 'FAIL');
  assert.equal(cuota.degraded, false);

  // Degraded previo (mezcla OK + fallo) se conserva.
  const mixtoConFallo = verdictOf([
    { status: 'OK', responded: true },
    { status: 'USAGE_LIMIT', responded: true, quota: true } as never,
  ]);
  assert.equal(mixtoConFallo.verdict, 'PASS');
  assert.equal(mixtoConFallo.degraded, true);
});

test('shouldVerifyViaClient: fallo de cuota API en zen/go exige verificación por cliente', async () => {
  // Regresión 2026-11-27 (owner): los créditos free del CLIENTE OpenCode son
  // una cuota separada de la API raw (oc_sk_*). Desqualificar un free model
  // por el FreeUsageLimitError de la API empujó el tráfico al substrate de
  // pago sin causa real.
  const { shouldVerifyViaClient } = await import('../../src/tools/model-inference-probe.js');
  assert.equal(shouldVerifyViaClient('USAGE_LIMIT', 'opencode-zen-C'), true);
  // Presupuesto de 1 verificación por corrida (átomo en la decisión): go
  // también calificaría por provider, pero el cupo ya está gastado.
  assert.equal(shouldVerifyViaClient('SUBSCRIPTION_REQUIRED', 'opencode-go-A'), false);
  // Providers no-cliente: la API raw ES la ruta de consumo (no gasta cupo).
  assert.equal(shouldVerifyViaClient('USAGE_LIMIT', 'ollama'), false);
  assert.equal(shouldVerifyViaClient('USAGE_LIMIT', 'opencode-zen-B'), false);
});
