#!/usr/bin/env node
/**
 * Probe de salud de proveedores de modelo.
 *
 * Por que existe (2026-11-06): el `model-enforcer` decide que modelo impone,
 * y hasta hoy lo decide contra `config/model-health-registry.json`, cuyo
 * `health.status` esta escrito a MANO y con evidencia VIEJA (el ultimo
 * `lastChecked` era de agosto). Con esa evidencia el enforcer impuso un modelo
 * que el propio registry marcaba como no disponible.
 *
 * La ausencia de evidencia NO es evidencia de salud. Este probe produce
 * evidencia FRESCA y con timestamp, en un archivo de runtime (no en el
 * catalogo versionado, para no ensuciar git en cada sesion):
 *
 *   .runtime/model-health-evidence.json
 *     { generatedAt, providers: { <id>: { reachable, models[], error?, checkedAt } } }
 *
 * El enforcer lo consulta: un modelo cuyo proveedor fue sondeado y resulto
 * INALCANZABLE queda descalificado, aunque el registry lo declare disponible.
 *
 * Uso:
 *   npx tsx src/tools/model-health-probe.ts           # sondea y escribe evidencia
 *   npx tsx src/tools/model-health-probe.ts --json    # salida machine-readable
 *   npx tsx src/tools/model-health-probe.ts --check   # no escribe, solo evalua
 *
 * Exit codes (contrato de la norma de verificaciones):
 *   0 = proveedor activo alcanzable o externo al sondeo HTTP (external)
 *   1 = el proveedor activo NO es alcanzable (comprobado)
 *   2 = INDETERMINADO (sin red / config ausente) — nunca se interpreta como 0
 */

import { permittedLocalTarget } from '../ml/local-probe-policy.js';
import { EXTERNAL_SUBSTRATE_PROVIDERS } from '../ml/external-substrates.js';
import { modelStatePath } from '../ml/model-session-state.js';
import { mkdirSync, writeFileSync } from 'fs';
import { dirname, join } from 'path';
import { readJsonOrNull } from '../core/json-io.js';
import {
  detectAuthKey,
  loadAuthFile,
  loadOpenCodeConfig,
  providerBaseURL,
  providerHeaders,
  type ProviderConfig,
} from '../ml/opencode-provider-config.js';

const ROOT = process.cwd();
const EVIDENCE_PATH = join(ROOT, '.runtime', 'model-health-evidence.json');
const ACTIVE_MODEL_PATH = modelStatePath(ROOT);

const PROBE_TIMEOUT_MS = 8000;

interface ProviderEvidence {
  reachable: boolean;
  models: number;
  error?: string;
  checkedAt: string;
}

interface EvidenceFile {
  generatedAt: string;
  providers: Record<string, ProviderEvidence>;
}

function log(msg: string): void {
  process.stdout.write(`${msg}\n`);
}

async function probeProvider(
  providerId: string,
  provider: ProviderConfig,
  auth: ReturnType<typeof loadAuthFile>,
): Promise<ProviderEvidence> {
  const checkedAt = new Date().toISOString();
  const baseURL = providerBaseURL(provider);
  if (!baseURL) {
    return { reachable: false, models: 0, error: 'sin baseURL', checkedAt };
  }
  const key = detectAuthKey(providerId, provider, auth)?.key ?? null;
  const headers = providerHeaders(provider, key);
  const url = `${baseURL.replace(/\/+$/, '')}/models`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      redirect: 'error',
      method: 'GET',
      headers,
      signal: controller.signal,
    });
    if (!res.ok) {
      await res.body?.cancel();
      return { reachable: false, models: 0, error: `HTTP ${res.status}`, checkedAt };
    }
    const data = (await res.json()) as { data?: Array<{ id?: string }> } | Array<{ id?: string }>;
    const items = Array.isArray(data) ? data : data.data || [];
    return {
      reachable: true,
      models: items.length,
      checkedAt,
    };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return { reachable: false, models: 0, error: msg, checkedAt };
  } finally {
    clearTimeout(timer);
  }
}

async function main(): Promise<number> {
  const jsonMode = process.argv.includes('--json');
  const checkOnly = process.argv.includes('--check');

  const config = loadOpenCodeConfig();
  if (!config?.provider || Object.keys(config.provider).length === 0) {
    if (jsonMode) log(JSON.stringify({ status: 'indeterminate', reason: 'sin providers' }));
    else log('[model-health-probe] INDETERMINADO: opencode.json no declara providers');
    return 2;
  }

  const auth = loadAuthFile();

  const providers: Record<string, ProviderEvidence> = {};
  for (const [id, provider] of Object.entries(config.provider)) {
    if (
      (!process.argv.includes('--allow-remote') || process.argv.includes('--local-only')) &&
      !permittedLocalTarget(id, providerBaseURL(provider) ?? '')
    )
      continue;
    providers[id] = await probeProvider(id, provider, auth);
  }

  const evidence: EvidenceFile = {
    generatedAt: new Date().toISOString(),
    providers,
  };

  if (!checkOnly) {
    mkdirSync(dirname(EVIDENCE_PATH), { recursive: true });
    writeFileSync(EVIDENCE_PATH, `${JSON.stringify(evidence, null, 2)}\n`, 'utf8');
  }

  const active = readJsonOrNull<{ model?: string; provider?: string }>(ACTIVE_MODEL_PATH);
  const activeModel = active?.model ?? '';
  const activeProvider = active?.provider ?? activeModel.split('/')[0] ?? '';
  const activeEvidence = providers[activeProvider];
  const external =
    !config.provider[activeProvider] &&
    !activeEvidence &&
    EXTERNAL_SUBSTRATE_PROVIDERS.has(activeProvider);

  const reachable = Object.values(providers).filter((p) => p.reachable).length;
  const total = Object.keys(providers).length;

  if (jsonMode) {
    log(
      JSON.stringify(
        {
          status: external
            ? 'external'
            : activeEvidence?.reachable
              ? 'ok'
              : activeEvidence
                ? 'unreachable'
                : 'indeterminate',
          generatedAt: evidence.generatedAt,
          providersReachable: reachable,
          providersTotal: total,
          activeProvider,
          activeReachable: activeEvidence?.reachable ?? null,
          evidencePath: EVIDENCE_PATH,
        },
        null,
        2,
      ),
    );
  } else {
    log(`[model-health-probe] ${reachable}/${total} proveedores alcanzables`);
    for (const [id, p] of Object.entries(providers)) {
      log(
        `  ${p.reachable ? 'OK  ' : 'FAIL'} ${id}: ${p.reachable ? `${p.models} modelos` : p.error}`,
      );
    }
    log(`[model-health-probe] evidencia -> ${EVIDENCE_PATH}`);
    if (activeProvider) {
      log(
        `[model-health-probe] proveedor activo '${activeProvider}': ${
          activeEvidence
            ? activeEvidence.reachable
              ? 'alcanzable'
              : `NO alcanzable (${activeEvidence.error})`
            : external
              ? 'externo (sin evidencia HTTP)'
              : 'sin evidencia'
        }`,
      );
    }
  }

  if (!activeEvidence) return external ? 0 : 2;
  return activeEvidence.reachable ? 0 : 1;
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error: unknown) => {
    console.error(
      `[model-health-probe] fatal: ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exitCode = 2;
  });
