#!/usr/bin/env npx tsx
/**
 * Model Fallback Runtime - Sistema de fallback automático en tiempo real
 *
 * Monitorea errores y automaticamente cambia modelos cuando:
 * 1. "Free usage exceeded, subscribe to Go" aparece
 * 2. Cualquier modelo configurado no está disponible
 * 3. Cuota agotada en cualquier proveedor
 *
 * Uso con agentes:
 *   npx tsx src/ml/model-fallback-runtime.ts --watch-agent sdd-apply
 *   npm run model:fallback -- --action watch --agent sdd-apply
 */

import { modelStatePath, saveSelection, observeSelection } from './model-session-state.js';
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'fs';
import { join, dirname } from 'path';
import { pathToFileURL } from 'url';
import { fallbackRank } from './model-cost.js';
import { isHealthCacheFresh } from './model-health-freshness.js';

const ROOT = process.cwd();
const HEALTH_REGISTRY_PATH = join(ROOT, 'config', 'model-health-registry.json');
const ACTIVE_MODEL_PATH = modelStatePath(ROOT);
const SESSION_STATE_PATH = join(ROOT, '.session', 'session-current.json');
const AGENT_STATE_DIR = join(dirname(ACTIVE_MODEL_PATH), 'agent-states');

interface ModelHealthRegistry {
  models: Record<
    string,
    {
      provider: string;
      capabilities?: string[];
      health: { status: string; lastChecked?: string | null };
      fallbackChain: string[];
    }
  >;
  routingRules: {
    orchestrator: { primary: string };
    subagents: { default: string; inheritFromOrchestrator: boolean };
  };
  errorPatterns: {
    quotaExceeded: string[];
    modelNotFound: string[];
    timeout: string[];
    authError: string[];
  };
}

interface ActiveModel {
  model: string;
  provider: string;
  enforcedAt: string;
  reason: string;
  previousModel?: string;
}

/**
 * Detecta si el mensaje de error indica cuota agotada
 */
function isQuotaExceeded(error: string): boolean {
  if (!existsSync(HEALTH_REGISTRY_PATH)) return false;

  const registry: ModelHealthRegistry = JSON.parse(readFileSync(HEALTH_REGISTRY_PATH, 'utf-8'));

  const patterns = registry.errorPatterns.quotaExceeded;
  const errorLower = error.toLowerCase();

  return patterns.some((pattern) => errorLower.includes(pattern.toLowerCase()));
}

/**
 * Obtiene el siguiente modelo disponible en la cadena de fallback
 */
function getNextAvailableModel(currentModel: string): string | null {
  if (!existsSync(HEALTH_REGISTRY_PATH)) return null;

  const registry: ModelHealthRegistry = JSON.parse(readFileSync(HEALTH_REGISTRY_PATH, 'utf-8'));

  if (!registry.models[currentModel]) return null;

  const fallbackChain = registry.models[currentModel].fallbackChain || [];

  const ids = new Set([...fallbackChain, registry.routingRules.subagents.default]);
  const now = Date.now();
  const available = [...ids].filter(
    (id) =>
      id !== currentModel &&
      registry.models[id]?.capabilities?.includes('tools') &&
      registry.models[id].health?.status === 'available' &&
      isHealthCacheFresh(registry.models[id].health, now),
  );
  available.sort(
    (a, b) => fallbackRank(a, registry.models[a]) - fallbackRank(b, registry.models[b]),
  );
  return available[0] ?? null;
}

/**
 * Cambia el modelo activo para la sesión actual
 */
function switchActiveModel(newModel: string, reason: string): boolean {
  console.log(`[MODEL-FALLBACK] Cambiando modelo: "${newModel}" (${reason})`);

  // Validar la capacidad antes de cambiar el estado temporal.
  if (!existsSync(HEALTH_REGISTRY_PATH)) return false;

  const registry: ModelHealthRegistry = JSON.parse(readFileSync(HEALTH_REGISTRY_PATH, 'utf-8'));

  const entry = registry.models[newModel];
  if (!entry?.capabilities?.includes('tools')) {
    console.error('Modelo desconocido o sin herramientas:', newModel);
    return false;
  }
  const currentPrimary = getCurrentModel();
  const activeModel: ActiveModel = {
    model: newModel,
    provider: registry.models[newModel]?.provider || 'unknown',
    enforcedAt: new Date().toISOString(),
    reason: reason,
    previousModel: currentPrimary,
  };

  saveSelection(ACTIVE_MODEL_PATH, activeModel);
  return true;
}

/**
 * Sistema de watch para errores de agente
 */
function watchAgentErrors(agentName: string): void {
  console.log(`[WATCH] Monitoreando errores para agente: ${agentName}`);

  // Crear directorio si no existe
  if (!existsSync(AGENT_STATE_DIR)) {
    mkdirSync(AGENT_STATE_DIR, { recursive: true });
  }

  const agentStatePath = join(AGENT_STATE_DIR, `${agentName}-state.json`);

  // Crear estado inicial si no existe
  if (!existsSync(agentStatePath)) {
    writeFileSync(
      agentStatePath,
      JSON.stringify(
        {
          agent: agentName,
          model: 'inherited',
          lastError: null,
          errorCount: 0,
          fallbackAttempts: 0,
          lastUpdated: new Date().toISOString(),
        },
        null,
        2,
      ),
      'utf-8',
    );
  }

  // Monitorear archivo de sesión para errores
  const sessionWatchPath = SESSION_STATE_PATH;

  if (!existsSync(sessionWatchPath)) {
    console.log(`❌ No se puede encontrar: ${sessionWatchPath}`);
    return;
  }

  console.log(`👁️  Monitoreando: ${sessionWatchPath}`);

  // El aviso sigue en recentErrors tras cambiar de modelo. Recordar solo conmutaciones
  // exitosas permite volver a buscar una alternativa si no había ninguna disponible.
  const switched = new Map<string, number>();
  const windowMs = 30_000;
  setInterval(() => {
    try {
      const now = Date.now();
      for (const [key, expires] of switched) {
        if (expires <= now) switched.delete(key);
      }
      const currentState = readFileSync(sessionWatchPath, 'utf-8');
      const data = JSON.parse(currentState);

      // Verificar errores recientes en la sesión
      interface SessionError {
        timestamp?: string;
        message?: string;
        text?: string;
      }
      const errors: SessionError[] = data.recentErrors || [];
      for (const error of errors) {
        if (typeof error?.timestamp !== 'string') continue;
        const stamp = Date.parse(error.timestamp);
        if (!Number.isFinite(stamp) || stamp > now || now - stamp >= windowMs) continue;
        const errorMessage = error.message || error.text || '';
        if (typeof errorMessage !== 'string') continue;
        const key = JSON.stringify([stamp, errorMessage]);
        if (switched.has(key)) continue;
        console.log(`[AGENT-ERROR] ${agentName}: ${errorMessage.substring(0, 100)}...`);

        if (isQuotaExceeded(errorMessage)) {
          console.log(`⚠️  Cuota agotada detectada para ${agentName}`);

          // Obtener modelo actual
          const currentModel = getCurrentModel();
          const nextModel = getNextAvailableModel(currentModel);

          if (nextModel) {
            console.log(`🔄 Cambiando a modelo: ${nextModel}`);
            const changed = switchActiveModel(
              nextModel,
              `Cuota agotada en ${currentModel} para agente ${agentName}`,
            );
            if (changed) switched.set(key, stamp + windowMs);
          } else {
            console.log(`❌ No hay modelo disponible para fallback`);
          }
        }
      }
    } catch {
      // Ignorar errores temporales
    }
  }, 5000); // Check cada 5 segundos
}

/**
 * Obtiene el modelo actual activo
 */
function getCurrentModel(): string {
  if (existsSync(ACTIVE_MODEL_PATH)) {
    const active: ActiveModel = JSON.parse(readFileSync(ACTIVE_MODEL_PATH, 'utf-8'));
    observeSelection(ACTIVE_MODEL_PATH, active);
    return active.model;
  }

  // Fallback al registro de salud
  if (existsSync(HEALTH_REGISTRY_PATH)) {
    const registry: ModelHealthRegistry = JSON.parse(readFileSync(HEALTH_REGISTRY_PATH, 'utf-8'));
    return registry.routingRules.orchestrator.primary;
  }

  return 'opencode-zen-C/big-pickle'; // Default
}

/**
 * Programa principal
 */
function main() {
  const args = process.argv.slice(2);

  if (args.includes('--watch-agent')) {
    const agentIndex = args.indexOf('--watch-agent');
    const agentName = args[agentIndex + 1];

    if (!agentName) {
      console.log('❌ Especifica nombre de agente: --watch-agent <nombre>');
      return;
    }

    watchAgentErrors(agentName);

    // Mantener proceso vivo
    setInterval(() => {
      // Heartbeat
    }, 60000);
  } else if (args.includes('--switch-model')) {
    const modelIndex = args.indexOf('--switch-model');
    const modelName = args[modelIndex + 1];
    const reason = args.slice(modelIndex + 2).join(' ') || 'Manual switch';

    if (!modelName) {
      console.log('❌ Especifica modelo: --switch-model <modelo> [razón]');
      return;
    }

    if (!switchActiveModel(modelName, reason)) process.exitCode = 1;
  } else if (args.includes('--get-current')) {
    console.log(`Modelo actual: ${getCurrentModel()}`);
  } else if (args.includes('--test-error')) {
    testErrorHandling();
  } else {
    console.log(`
Model Fallback Runtime v1.0

Uso:
  npx tsx src/ml/model-fallback-runtime.ts --watch-agent <agent>   // Monitorear agente específico
  npx tsx src/ml/model-fallback-runtime.ts --switch-model <modelo> [razón] // Cambiar modelo
  npx tsx src/ml/model-fallback-runtime.ts --get-current            // Ver modelo actual
  npx tsx src/ml/model-fallback-runtime.ts --test-error            // Probar detección de error

Comando npm:
  npm run model:fallback -- --action watch --agent sdd-apply
  npm run model:fallback -- --action switch --model ollama/qwen2.5-coder:14b
  npm run model:fallback -- --action check

Descripción:
  Sistema de fallback automático que detecta errores de "Free usage exceeded"
  y cambia automáticamente a un modelo disponible.
    `);
  }
}

/**
 * Función de prueba
 */
function testErrorHandling(): void {
  console.log('🧪 Probando detección de errores...\n');

  const testErrors = [
    'Free usage exceeded, subscribe to Go',
    'API rate limit exceeded',
    'quota exceeded for model opencode-zen-C/big-pickle',
    'Credits exhausted',
    'Too many requests',
    'Model opencode-zen-C/big-pickle not found',
    'Unknown error occurred',
  ];

  testErrors.forEach((error) => {
    const isQuota = isQuotaExceeded(error);
    console.log(`${isQuota ? '✅' : '❌'} "${error.substring(0, 40)}..." -> Quota: ${isQuota}`);
  });

  console.log('\n🔍 Probando fallback chain...');
  const currentModel = getCurrentModel();
  console.log(`Modelo actual: ${currentModel}`);

  const nextModel = getNextAvailableModel(currentModel);
  console.log(`Próximo modelo disponible: ${nextModel || 'Ninguno'}`);

  if (nextModel) {
    console.log(
      `\n📋 To switch: npx tsx src/ml/model-fallback-runtime.ts --switch-model "${nextModel}" "Test switch"`,
    );
  }
}

// Ejecutar (ESM main-module check — require.main is unavailable in ESM)
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}

export { isQuotaExceeded, getNextAvailableModel, switchActiveModel, getCurrentModel };
