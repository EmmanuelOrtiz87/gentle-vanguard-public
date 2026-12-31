#!/usr/bin/env npx tsx
/**
 * Model Enforcer - Selección por capacidades, costo y contexto de sesión
 *
 * Cuando se detecta que un modelo tiene cuota agotada o no está disponible,
 * elige una alternativa con herramientas para esta sesión.
 *
 * Uso: npx tsx src/ml/model-enforcer.ts [--check] [--apply]
 */

import {
  modelSessionScope,
  modelStatePath,
  readSelection,
  saveSelection,
} from './model-session-state.js';
import { parseTomlScalars } from '../tokens/token-safety.js';
import { EXTERNAL_SUBSTRATE_PROVIDERS } from './external-substrates.js';
import { modelCostClass } from './model-cost.js';
import { automaticBudget } from './model-adaptation.js';
import { readFileSync, existsSync } from 'fs';
import { join, resolve } from 'path';
import { pathToFileURL } from 'node:url';
import { writeSessionConfig } from '../tools/opencode-session-scope.js';
import {
  inferenceEvidencePath,
  findInferenceEntry,
  inferenceVerdictFor,
  loadInferenceEvidence,
  type InferenceEvidenceFile,
} from './model-inference-evidence.js';

const ROOT = process.cwd();
const REGISTRY_PATH = join(ROOT, 'config', 'model-health-registry.json');
const ACTIVE_MODEL_PATH = modelStatePath(ROOT);
const PREFERENCE_PATH = join(ROOT, 'config', 'model-preference.json');

const FREE_MODEL = 'opencode-zen-C/big-pickle';
const FREE_PROVIDER = 'opencode';

interface ModelPreference {
  preferredModel?: string;
  preferredProvider?: string;
  fallbackModel?: string;
  /** Suscripción del cliente nativo, sin redirigirla a otro proveedor. */
  substrateModel?: string;
}

function readPreference(): ModelPreference {
  try {
    return JSON.parse(readFileSync(PREFERENCE_PATH, 'utf-8')) as ModelPreference;
  } catch {
    return {};
  }
}

function getPreferredModel(): { model: string; provider: string } {
  const preference = readPreference();
  if (preference.preferredModel) {
    return {
      model: preference.preferredModel,
      provider: preference.preferredProvider ?? preference.preferredModel.split('/')[0],
    };
  }
  return { model: FREE_MODEL, provider: FREE_PROVIDER };
}

interface Requirements {
  reliability?: ReturnType<typeof automaticBudget>['reliability'];
  capabilities?: string[];
  inputTokens?: number;
  outputTokens?: number;
  host?: string;
  nativeModel?: string;
}

function fits(entry: ModelEntry, needs: Requirements) {
  if (needs.capabilities?.some((cap) => !entry.capabilities?.includes(cap))) return false;
  const input = needs.inputTokens ?? 0;
  const output = needs.outputTokens ?? 0;
  if (![input, output, input + output].every((n) => Number.isSafeInteger(n) && n >= 0))
    return false;
  if (input + output === 0) return true;
  // maxTokens is ambiguous in older entries (MiMo stores its output limit there).
  const window = entry.contextWindow;
  return (
    typeof window === 'number' &&
    Number.isSafeInteger(window) &&
    input + output <= window &&
    input <= (entry.inputLimit ?? window) &&
    output <= (entry.outputLimit ?? window)
  );
}

export type CandidateDecision = {
  id: string;
  tools: boolean;
  window: number | null;
  hostCompatible: boolean;
  quota: 'exhausted' | 'unknown';
  reason: string;
};
export function resolveTargetModel(
  status: {
    healthy: string[];
    unhealthy: string[];
    qualified: string[];
    disqualified?: string[];
    unreachable?: string[];
    quotaFailures?: string[];
  },
  preferred: { model: string; provider: string },
  registry: ModelRegistry,
  needs: Requirements = {},
  diagnostics?: CandidateDecision[],
): { target: { model: string; provider: string } | null; reason: string } {
  const excluded = new Set([...(status.unreachable ?? []), ...(status.disqualified ?? [])]);
  const { fallbackModel, substrateModel } = readPreference();
  const candidates = [];
  for (const [id, entry] of Object.entries(registry.models)) {
    const provider = entry.provider ?? id.split('/')[0];
    const native = EXTERNAL_SUBSTRATE_PROVIDERS.has(provider);

    const tools = declaresTools(registry, id);
    const hostCompatible = !native || (provider === needs.host && id === needs.nativeModel);
    const quota =
      status.disqualified?.includes(id) && status.quotaFailures?.includes(id)
        ? 'exhausted'
        : 'unknown';
    const decision: CandidateDecision = {
      id,
      tools,
      window: entry.contextWindow ?? null,
      hostCompatible,
      quota,
      reason: 'eligible',
    };
    diagnostics?.push(decision);
    if (excluded.has(id)) {
      decision.reason =
        quota === 'exhausted'
          ? 'quota'
          : status.disqualified?.includes(id)
            ? 'inference'
            : 'unreachable';
      continue;
    }
    if (!tools) {
      decision.reason = 'tools';
      continue;
    }
    if (!fits(entry, needs)) {
      decision.reason = needs.capabilities?.some((c) => !entry.capabilities?.includes(c))
        ? 'capability'
        : entry.contextWindow === undefined
          ? 'unknown-window'
          : 'budget';
      continue;
    }
    if (!hostCompatible) {
      decision.reason = 'host';
      continue;
    }

    const qualified = status.qualified.includes(id);
    const kind = modelCostClass(id, entry);
    const local = kind === 'local';
    const subscription = kind === 'subscription';
    const paid = kind === 'metered';
    const price =
      paid && !entry.costPer1kTokens
        ? Infinity
        : (entry.costPer1kTokens?.input ?? 0) * (needs.inputTokens ?? 1) +
          (entry.costPer1kTokens?.output ?? 0) * (needs.outputTokens ?? 1);
    const preferredId = id === preferred.model;
    const fallback = id === fallbackModel && entry.tier === 'free';
    const healthy = status.healthy.includes(id) || qualified;
    if (local && !healthy) {
      decision.reason = 'local-health';
      continue;
    }
    if (kind === 'free' && !preferredId && !fallback && !healthy) {
      decision.reason = 'free-health';
      continue;
    }
    if (paid && needs.host && !qualified && !preferredId) {
      decision.reason = 'metered-access';
      continue;
    }
    // A catalog listing alone does not demonstrate access to a paid plan.
    const activePlan = subscription && (native || qualified);
    if (needs.host && subscription && !activePlan && !preferredId && id !== substrateModel) {
      decision.reason = 'subscription';
      continue;
    }
    const priority = local ? 4 : paid ? 3 : activePlan ? 0 : subscription ? 2 : 1;
    const preference = native ? 0 : preferredId ? 1 : fallback ? 2 : 3;
    const penalty = needs.reliability?.find((row) => row.model === id)?.penalty ?? 0;
    candidates.push({ id, provider, priority, preference, qualified, price, penalty });
  }
  candidates.sort(
    (a, b) =>
      a.priority - b.priority ||
      Number(b.qualified) - Number(a.qualified) ||
      a.price - b.price ||
      a.penalty - b.penalty ||
      a.preference - b.preference,
  );
  const best = candidates[0];
  for (const row of diagnostics ?? [])
    if (row.reason === 'eligible') row.reason = row.id === best?.id ? 'selected' : 'lower-rank';
  if (!best)
    return {
      target: null,
      reason: 'Sin modelo compatible con herramientas, contexto y disponibilidad',
    };
  const route = [
    'suscripción',
    'gratuito',
    'suscripción de respaldo',
    'pago por uso',
    'local de último recurso',
  ][best.priority];
  return {
    target: { model: best.id, provider: best.provider },
    reason: `${route} · ${best.qualified ? 'evidencia vigente' : 'sin confirmación vigente'}`,
  };
}

interface ModelEntry {
  provider: string;
  health: { status: string };
  tier?: string;
  contextWindow?: number;
  inputLimit?: number;
  outputLimit?: number;
  requiresLocal?: boolean;
  costPer1kTokens?: { input: number; output: number };
  capabilities?: string[];
  fallbackChain?: string[];
}

/**
 * Capacidad que la flota de agentes necesita: sin "tools" el agente no puede
 * trabajar (no lee archivos, no ejecuta comandos).
 */
export const REQUIRED_AGENT_CAPABILITY = 'tools';

/** ¿El modelo declara la capability que necesitan los agentes? */
export function declaresTools(registry: ModelRegistry, modelId: string): boolean {
  const caps = registry.models[modelId]?.capabilities;
  return Array.isArray(caps) && caps.includes(REQUIRED_AGENT_CAPABILITY);
}

interface ModelRegistry {
  models: Record<string, ModelEntry>;
  routingRules: {
    orchestrator: { primary: string };
    subagents: { default: string };
  };
}

type LogEntry = {
  timestamp: string;
  action: string;
  details: string;
};

function log(message: string): void {
  const entry: LogEntry = {
    timestamp: new Date().toISOString(),
    action: 'ENFORCER',
    details: message,
  };
  console.log(`[${entry.timestamp}] ${message}`);
}

/**
 * Evidencia FRESCA de disponibilidad de proveedores.
 *
 * Lo que dice `config/model-health-registry.json` es `health.status`, pero ese
 * dato esta escrito a mano y envejece (el ultimo `lastChecked` era de agosto).
 * La ausencia de evidencia no es evidencia de salud. Este archivo lo escribe
 * `src/tools/model-health-probe.ts` con un timestamp real.
 */
interface ProviderEvidence {
  reachable: boolean;
  models: number;
  error?: string;
  checkedAt: string;
}

const EVIDENCE_PATH = join(ROOT, '.runtime', 'model-health-evidence.json');
/** Evidencia mas vieja que esto se considera ausente (no descalifica). */
const EVIDENCE_TTL_MS = 6 * 60 * 60 * 1000;

function loadProviderEvidence(): Record<string, ProviderEvidence> {
  try {
    const file = JSON.parse(readFileSync(EVIDENCE_PATH, 'utf-8')) as {
      providers?: Record<string, ProviderEvidence>;
    };
    return file.providers ?? {};
  } catch {
    return {};
  }
}

/**
 * El id del modelo puede venir del registry con un provider que no coincide
 * con el id de OpenCode (`opencode-go` vs `opencode-go-A`). Se prueban los
 * candidatos y gana el primero que tenga evidencia.
 */
function evidenceFor(
  modelId: string,
  registryProvider: string,
  evidence: Record<string, ProviderEvidence>,
): ProviderEvidence | undefined {
  const candidates = [
    registryProvider,
    modelId.split('/')[0],
    modelId.split('/').slice(0, 2).join('/'),
  ];
  for (const candidate of candidates) {
    if (candidate && evidence[candidate]) return evidence[candidate];
  }
  return undefined;
}

function checkModelHealth(registry: ModelRegistry): {
  healthy: string[];
  unhealthy: string[];
  evidenceAgeHours: number | null;
  qualified: string[];
  disqualified: string[];
  unreachable: string[];
  quotaFailures: string[];
} {
  const evidence = loadProviderEvidence();
  const cutoff = Date.now() - EVIDENCE_TTL_MS;

  // Evidencia de INFERENCIA REAL (src/tools/model-inference-probe.ts):
  // un modelo que RESPONDIO con error esta descalificado aunque el registry
  // lo declare disponible. La ausencia de evidencia NO descalifica: solo la
  // prueba contraria (inferencia fallida y vigente) lo hace.
  const inference = loadInferenceEvidence(inferenceEvidencePath(ROOT));
  const now = Date.now();

  const healthy: string[] = [];
  const unhealthy: string[] = [];
  const qualified: string[] = [];
  const disqualified: string[] = [];
  const quotaFailures: string[] = [];
  const unreachable: string[] = [];
  let evidenceAgeHours: number | null = null;

  for (const [id, model] of Object.entries(registry.models)) {
    const isHealthy = model.health.status === 'available';

    // La INFERENCIA REAL manda sobre la alcanzabilidad del catalogo.
    // Antes el orden era el inverso: una evidencia de proveedor vieja (por
    // ejemplo "ollama inalcanzable" de cuando el servidor local estaba caido)
    // vetaba el modelo y el loop continuaba ANTES de mirar la inferencia.
    // Un modelo que acaba de responder no puede ser "inalcanzable".
    const verdict = inferenceVerdictFor(inference, id, now);
    if (verdict === 'FAIL') {
      disqualified.push(id);
      if (findInferenceEntry(inference, id)?.quota === true) quotaFailures.push(id);
      unhealthy.push(id);
      continue;
    }
    if (verdict === 'PASS') {
      // Una inferencia REAL exitosa es salud. El `health.status` del registry
      // esta escrito a mano y envejece: no puede vetar una medicion vigente.
      // Sin esta regla, un modelo local que responde bien seguiria siendo
      // "unknown" y el stack se quedaria sin modelo mientras la cuota remota
      // esta agotada.
      qualified.push(id);
      healthy.push(id);
      continue;
    }

    // Sin veredicto de inferencia: manda la evidencia de proveedor y el
    // estado estatico del registry.
    const providerEvidence = evidenceFor(id, model.provider, evidence);
    if (providerEvidence) {
      const ageHours = (Date.now() - Date.parse(providerEvidence.checkedAt)) / 3_600_000;
      if (evidenceAgeHours === null || ageHours < evidenceAgeHours) evidenceAgeHours = ageHours;
      const fresh = Date.parse(providerEvidence.checkedAt) > cutoff && ageHours >= 0;
      if (fresh && !providerEvidence.reachable) {
        unhealthy.push(id);
        unreachable.push(id);
        continue;
      }
    }

    if (isHealthy) {
      healthy.push(id);
    } else {
      unhealthy.push(id);
    }
  }

  return {
    healthy,
    unhealthy,
    evidenceAgeHours,
    qualified,
    disqualified,
    unreachable,
    quotaFailures,
  };
}

function sessionRequirements(args: string[]): Requirements {
  const host = modelSessionScope({ ...process.env }).kind;
  const needs: Requirements = { host, capabilities: [] };
  if (host === 'codex') {
    const path = join(ROOT, '.codex', 'config.toml');
    if (existsSync(path)) {
      const profile = parseTomlScalars(readFileSync(path, 'utf8'));
      if (typeof profile.model === 'string') needs.nativeModel = 'codex/' + profile.model;
    }
  }
  for (let i = 0; i < args.length; i += 2) {
    const key = args[i];
    const value = args[i + 1];
    if (key === '--capability' && value && /^[a-z][a-z0-9-]*$/.test(value)) {
      needs.capabilities?.push(value);
    } else if (
      (key === '--input-tokens' || key === '--output-tokens') &&
      value &&
      /^\d+$/.test(value) &&
      Number.isSafeInteger(Number(value))
    ) {
      needs[key === '--input-tokens' ? 'inputTokens' : 'outputTokens'] = Number(value);
    } else throw new Error('Requisito de selección inválido: ' + key);
  }
  return needs;
}

function evaluate(needs: Requirements, prompt = '') {
  const registry: ModelRegistry = JSON.parse(readFileSync(REGISTRY_PATH, 'utf-8'));
  const preferred = getPreferredModel();
  const status = checkModelHealth(registry);
  const { reliability, ...estimate } = automaticBudget(ROOT, prompt);
  needs.reliability = reliability.filter((row) => Object.hasOwn(registry.models, row.model));
  needs.inputTokens ??= estimate.inputTokens;
  needs.outputTokens ??= estimate.outputTokens;
  const diagnostics: CandidateDecision[] = [];
  const { target, reason } = resolveTargetModel(status, preferred, registry, needs, diagnostics);
  return { registry, preferred, status, target, reason, needs, estimate, diagnostics };
}

/** Read-only advice for an already sanitized task. Never changes a running host. */
export function recommendTask(prompt: string) {
  const { target, reason, needs, estimate } = evaluate(sessionRequirements([]), prompt);
  return { target, reason, needs, estimate };
}

function enforceModel(needs: Requirements, preview: boolean): void {
  const { registry, preferred, status, target, reason, estimate, diagnostics } = evaluate(needs);
  if (preview) {
    console.log(
      JSON.stringify(
        {
          target,
          reason,
          needs,
          estimate,
          diagnostics,
          qualified: status.qualified,
          disqualified: status.disqualified,
          unreachable: status.unreachable,
        },
        null,
        2,
      ),
    );
    return;
  }
  log('=== SELECCIÓN DE MODELO PARA LA SESIÓN ===');
  log(
    `Contexto (${estimate.source}) · entrada ${needs.inputTokens} · salida ${needs.outputTokens} · historial degradado ${estimate.degraded}`,
  );

  log(`Modelos disponibles según registro o evidencia: ${status.healthy.join(', ')}`);
  log(`Modelos con problemas: ${status.unhealthy.join(', ')}`);
  log(
    `Calificados por inferencia real: ${status.qualified.join(', ') || 'ninguno'}` +
      ` | Descalificados: ${status.disqualified.join(', ') || 'ninguno'}`,
  );
  if (status.evidenceAgeHours === null) {
    log(
      'Evidencia de proveedores: AUSENTE (sin probe) — el registry manda, pero su health.status es estatico',
    );
  } else {
    log(
      `Evidencia de proveedores: probe de hace ${status.evidenceAgeHours.toFixed(1)}h (un proveedor inalcanzable descalifica sus modelos)`,
    );
  }

  log(reason);

  // Sin ningun modelo disponible NO hay un routing mejor que el actual:
  // cambiarlo solo genera churn y deja el stack peor. El FAIL queda
  // reportado por el watchtower (model-provider-health / inference probe).
  if (!target) {
    log('❌ ERROR: No hay modelos saludables disponibles');
    log(
      `   Descalificados por inferencia real: ${status.disqualified.join(', ') || 'ninguno'}` +
        ` | Sin calificar: ${status.healthy.length === 0 ? 'todos' : '—'}`,
    );
    log('   Routing NO se modifica (no hay modelo alternativo probado)');
    process.exit(0);
  }

  log(`Modelo preferido: ${preferred.model}; seleccionado: ${target.model}`);

  // La disponibilidad temporal no cambia la política versionada.
  const previous = readSelection(ACTIVE_MODEL_PATH);
  const activeModel = {
    model: target.model,
    provider: target.provider,
    enforcedAt: new Date().toISOString(),
    reason,
    previousModel: previous?.model ?? registry.routingRules.orchestrator.primary,
  };

  saveSelection(ACTIVE_MODEL_PATH, activeModel);
  log('✅ Modelo activo guardado');
  try {
    const sessionPath = writeSessionConfig(ROOT);
    log(`Configuración de sesión de OpenCode preparada en ${sessionPath}`);
  } catch (error) {
    log(
      `WARN: could not prepare OpenCode session: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  // 5. Exportar para el shell
  console.log('\n=== VARIABLES DE ENTORNO ===');
  console.log(`export GENTLE_VANGUARD_ACTIVE_MODEL="${target.model}"`);
  console.log(`export GENTLE_VANGUARD_PROVIDER="${target.provider}"`);
  console.log(`export GENTLE_VANGUARD_MODEL_ENFORCED="true"`);

  log('=== ENFORCEMENT COMPLETADO ===');
}

function checkCurrentStatus(): void {
  console.log('=== ESTADO ACTUAL DE MODELOS ===\n');

  const registry: ModelRegistry = JSON.parse(readFileSync(REGISTRY_PATH, 'utf-8'));
  const inference: InferenceEvidenceFile | null = loadInferenceEvidence(
    inferenceEvidencePath(ROOT),
  );
  const now = Date.now();

  console.log('Modelos en registro:');
  for (const [id, model] of Object.entries(registry.models)) {
    const isHealthy = model.health.status === 'available';
    const cost = model.costPer1kTokens;
    const isFree = model.tier === 'free' && cost?.input === 0 && cost.output === 0;
    const icon = isHealthy && isFree ? '✅' : '⚠️';
    const verdict = inferenceVerdictFor(inference, id, now);
    const inferenceLabel =
      verdict === 'PASS'
        ? 'calificado (inferencia real OK)'
        : verdict === 'FAIL'
          ? 'DESCALIFICADO (la inferencia real fallo)'
          : 'sin veredicto de inferencia';
    console.log(`  ${icon} ${id}`);
    console.log(`     Estado: ${model.health.status}`);
    console.log(
      `     Costo: $${model.costPer1kTokens?.input ?? 0}/$${model.costPer1kTokens?.output ?? 0} per 1k`,
    );
    console.log(`     Gratis: ${isFree ? 'SÍ ✓' : 'NO'}`);
    console.log(`     Inferencia real: ${inferenceLabel}`);
    console.log();
  }

  console.log('=== CONFIGURACIÓN DE ROUTING ===');
  console.log(`Primary: ${registry.routingRules.orchestrator.primary}`);
  console.log(`Default: ${registry.routingRules.subagents.default}`);
  console.log();

  console.log('=== MODELO ACTIVO ===');
  if (existsSync(ACTIVE_MODEL_PATH)) {
    const active = JSON.parse(readFileSync(ACTIVE_MODEL_PATH, 'utf-8'));
    console.log(`Modelo: ${active.model}`);
    console.log(`Provider: ${active.provider}`);
    console.log(`Desde: ${active.enforcedAt || active.changedAt}`);
    if (active.reason) console.log(`Razón: ${active.reason}`);
  } else {
    console.log('⚠️ No hay modelo activo configurado');
  }
}

function main(): void {
  const args = process.argv.slice(2);
  const command = args[0];

  switch (command) {
    case '--check':
      checkCurrentStatus();
      break;
    case '--recommend':
    case '--apply':
    case '--force':
      enforceModel(sessionRequirements(args.slice(1)), command === '--recommend');
      break;
    default:
      console.log(`
Selector de modelos

Uso:
  node --import tsx src/ml/model-enforcer.ts --recommend [--capability reasoning] [--input-tokens N] [--output-tokens N]
  node --import tsx src/ml/model-enforcer.ts --check    # Verificar estado actual
  npx tsx src/ml/model-enforcer.ts --apply     # Aplicar enforcement
  npx tsx src/ml/model-enforcer.ts --force     # Forzar reasignación

Descripción:
  Selecciona un modelo para la sesión según disponibilidad y capacidades.
`);
  }
}

// CLI Guard: importar el modulo NO debe imponer el modelo. Un `import` en un
// test o en otro modulo ejecutaba el enforcement como efecto secundario
// (medido 2026-11-18: el test del filtro de capabilities imprimia el banner
// del enforcer al importarlo).
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  void main();
}
