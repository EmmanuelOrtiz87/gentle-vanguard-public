#!/usr/bin/env node
/**
 * Probe de INFERENCIA REAL del modelo (no de catalogo).
 *
 * Por que existe (2026-11-06): la evidencia de salud de modelos hasta ahora
 * era un `GET /models` — "el proveedor es ALCANZABLE". Eso no dice si el
 * modelo RESPONDE. Un proveedor puede listar 45 modelos y no servir ninguno
 * (cuota, cliente restringido, sin suscripcion). El doctor ya hacia
 * `POST /chat/completions`, pero su resultado moria con el proceso.
 *
 * Este probe deja la evidencia donde el stack ya la sabe leer:
 *   .runtime/model-inference-evidence.json  (TTL, taxonomia compartida)
 *   token_usage                             (una fila real por inferencia OK)
 *
 * Con eso el watchtower puede dejar de suponer y el enforcer puede enrutar
 * solo a modelos CUALIFICADOS (inferencia real reciente y exitosa).
 *
 * Uso:
 *   npm run models:infer                       # sondea modelos locales
 *   npm run models:infer -- --allow-remote --model opencode-zen-C/big-pickle
 *   npm run models:infer -- --check            # NO sondea: evalua evidencia
 *   npm run models:infer -- --json             # salida machine-readable
 *
 * Exit codes (contrato de la norma de verificaciones):
 *   0 = AL MENOS UN objetivo respondio OK, o el modelo activo vive en un
 *       substrate host CLI (EXTERNAL_SUBSTRATE — codex/zcode/...: sin HTTP que
 *       sondear; servicio acreditado por el doctor del host, DEGRADED)
 *   1 = NINGUN objetivo respondio OK y al menos uno respondio con error
 *       (corte comprobado: no queda ningun modelo cualificado)
 *   2 = INDETERMINADO (sin config/credencial, o solo fallos de transporte)
 *
 * Por que asi (2026-11-18): con cuota remota agotada y el fallback local sano,
 * el veredicto anterior (FAIL si CUALQUIER objetivo fallaba) reportaba un
 * corte total inexistente en cada arranque. El step del autostart no debe
 * fallar cuando el stack SI puede inferir.
 */

import { modelStatePath } from '../ml/model-session-state.js';
import { existsSync, mkdirSync, readFileSync, writeFileSync, copyFileSync, mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { spawn as nodeSpawn } from 'child_process';
import { join } from 'path';
import { permittedLocalTarget, requireLocalOllama } from '../ml/local-probe-policy.js';
import { DEFAULT_OLLAMA_MODEL } from '../eval/ollama-substrate.js';
import { EXTERNAL_SUBSTRATE_PROVIDERS } from '../ml/external-substrates.js';
import { discoverLocalModels } from '../ml/local-provider-discovery.js';
import { dirname } from 'path';
import { createRequire } from 'module';
import type Database from 'better-sqlite3';
import {
  classifyProviderError,
  classifyProviderResponse,
} from '../ml/provider-response-classifier.js';
import {
  detectAuthKey,
  loadAuthFile,
  loadOpenCodeConfig,
  providerBaseURL,
  providerHeaders,
  type ProviderConfig,
} from '../ml/opencode-provider-config.js';
import {
  DEFAULT_INFERENCE_TTL_SECONDS,
  INFERENCE_EVIDENCE_VERSION,
  bareModelId,
  evaluateInferenceEntry,
  findInferenceEntry,
  inferenceEvidencePath,
  loadInferenceEvidence,
  providerBaseId,
  type InferenceEvidenceEntry,
  type InferenceEvidenceFile,
} from '../ml/model-inference-evidence.js';

const _require = createRequire(import.meta.url);
const ROOT = process.cwd();

const DEFAULT_TIMEOUT_MS = 20_000;
/**
 * Presupuesto para destinos LOCALES: cargan el modelo desde disco, no viajan
 * por la red. Medido: `qwen2.5-coder:14b` = 30,9 s en frio y 456 ms caliente.
 */
const DEFAULT_LOCAL_TIMEOUT_MS = 90_000;
/** Session id del probe: NO es el id de la sesion del agente (no suma al budget). */
const PROBE_SESSION_ID = 'probe:model-inference';

/**
 * Providers cuya ruta de CONSUMO es el cliente OpenCode (sesión interactiva,
 * credencial OAuth `opencode`), no la API raw con la API key del account
 * (`oc_sk_*`). Medido 2026-11-27: la API raw de las 3 cuentas zen reportó
 * `FreeUsageLimitError` mientras una sesión real del cliente sirvió 34.8k
 * input tokens a costo 0 en `opencode-zen-C/big-pickle` — dos cuotas
 * separadas. Un fallo de cuota de la API NO es evidencia de que el cliente
 * no sirva: se verifica por la ruta del cliente antes de descalificar.
 */
const CLIENT_PATH_PROVIDERS = /^opencode-(zen|go)/i;
/** Presupuesto de verificación por cliente por corrida (latencia del autostart). */
const MAX_CLIENT_VERIFICATIONS_PER_RUN = 1;
let clientVerificationsUsed = 0;

/**
 * true si un fallo de cuota API en este provider exige verificación por
 * cliente. CONSUME presupuesto al decidir true (átomo: decidir y gastar es
 * una sola operación — la llamada que decide es la que verifica).
 */
export function shouldVerifyViaClient(status: string, provider: string): boolean {
  if (!CLIENT_PATH_PROVIDERS.test(provider)) return false;
  if (status !== 'USAGE_LIMIT' && status !== 'SUBSCRIPTION_REQUIRED') return false;
  if (clientVerificationsUsed >= MAX_CLIENT_VERIFICATIONS_PER_RUN) return false;
  clientVerificationsUsed += 1;
  return true;
}

interface ClientVerification {
  served: boolean;
  detail: string;
  latencyMs: number;
}

/**
 * Verificación por la ruta de consumo real: `opencode run -m <id>`.
 * NORM-OPENCODE-001: la config viaja como COPIA temporal — el canon del repo
 * nunca se muta por una sesión headless. `--pure` evita plugins externos
 * (más liviano y sin hooks de la sesión del agente).
 */
async function verifyViaOpencodeClient(
  target: Target,
  timeoutMs: number,
): Promise<ClientVerification> {
  // El presupuesto se consume en shouldVerifyViaClient (decisión átomo).
  const started = Date.now();
  let tempConfig: string | null = null;
  try {
    const tempDir = mkdtempSync(join(tmpdir(), 'gv-opencode-probe-'));
    tempConfig = join(tempDir, 'opencode.json');
    copyFileSync(join(ROOT, 'opencode.json'), tempConfig);
  } catch {
    tempConfig = null; // sin canon legible: correr igual (mejor esfuerzo)
  }
  return await new Promise<ClientVerification>((resolve) => {
    const child = nodeSpawn(
      'opencode',
      [
        'run',
        '-m',
        target.key,
        '--pure',
        '--format',
        'json',
        // Sin tarea ejecutable: cualquier instrucción de trabajo dispara el
        // protocolo de inicio de sesión del AGENTS.md y el agente corre steps
        // en vez de responder (medido 2026-11-27).
        'Ping de infraestructura: no ejecutes ninguna herramienta. Responde unicamente con la palabra OK.',
      ],
      {
        env: { ...process.env, ...(tempConfig ? { OPENCODE_CONFIG: tempConfig } : {}) },
        windowsHide: true,
        // stdin ignorado: opencode sin TTY lo interpreta como prompt por pipe
        // y se queda esperando (mismo contrato que harness-loop).
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', (d) => (stdout += String(d)));
    child.stderr?.on('data', (d) => (stderr += String(d)));
    const timer = setTimeout(() => child.kill(), timeoutMs);
    const finish = (served: boolean, detail: string): void => {
      clearTimeout(timer);
      resolve({ served, detail: detail.slice(0, 160), latencyMs: Date.now() - started });
    };
    child.on('close', (code) => {
      // Un step-finish del stream NDJSON prueba inferencia servida (la
      // respuesta puede ser tool-calls o texto — lo que acredita es que el
      // modelo respondió, no el contenido).
      const ok = code === 0 && /"type":"step-finish"/.test(stdout);
      finish(
        ok,
        ok
          ? 'servido por el CLIENTE OpenCode (la cuota free del cliente es separada de la API raw)'
          : `cliente exit=${code}: ${(stderr || stdout).slice(-120)}`,
      );
    });
    child.on('error', (err) => finish(false, `spawn cliente: ${err.message}`));
  });
}

interface Target {
  provider: string;
  /** Id bare que entiende el provider (los catalogos de opencode usan ids bare). */
  model: string;
  /** Id completo `provider/model`, que es como se indexa la evidencia. */
  key: string;
}

interface ProbeOutcome extends InferenceEvidenceEntry {
  key: string;
}

function log(msg: string): void {
  process.stdout.write(`${msg}\n`);
}

function readJson<T>(path: string): T | null {
  try {
    return JSON.parse(readFileSync(path, 'utf-8')) as T;
  } catch {
    return null;
  }
}

function activeModel(): { model: string; provider: string } | null {
  const active = readJson<{ model?: string; provider?: string }>(modelStatePath(ROOT));
  if (!active?.model) return null;
  const provider =
    active.provider || (active.model.includes('/') ? active.model.split('/')[0] : '');
  return { model: active.model, provider };
}

function parseArgs(argv: string[]): {
  json: boolean;
  check: boolean;
  registry: boolean;
  models: string[];
  ttl: number;
  timeoutMs: number;
  localTimeoutMs: number;
  writeDb: boolean;
  evidencePath: string | null;
} {
  const models: string[] = [];
  let ttl = DEFAULT_INFERENCE_TTL_SECONDS;
  let timeoutMs = DEFAULT_TIMEOUT_MS;
  let localTimeoutMs = DEFAULT_LOCAL_TIMEOUT_MS;
  let evidencePath: string | null = null;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--json') continue;
    if (arg === '--check') continue;
    if (arg === '--no-db') continue;
    if (arg === '--registry') continue;
    if (arg === '--model') {
      const next = argv[i + 1];
      if (next && !next.startsWith('-')) {
        models.push(next);
        i += 1;
      }
      continue;
    }
    if (arg === '--evidence') {
      const next = argv[i + 1];
      if (next && !next.startsWith('-')) {
        evidencePath = next;
        i += 1;
      }
      continue;
    }
    if (arg === '--ttl') {
      const next = Number(argv[i + 1]);
      if (Number.isFinite(next) && next > 0) {
        ttl = next;
        i += 1;
      }
      continue;
    }
    if (arg === '--timeout') {
      const next = Number(argv[i + 1]);
      if (Number.isFinite(next) && next > 0) {
        timeoutMs = next;
        i += 1;
      }
      continue;
    }
    if (arg === '--local-timeout') {
      const next = Number(argv[i + 1]);
      if (Number.isFinite(next) && next > 0) {
        localTimeoutMs = next;
        i += 1;
      }
      continue;
    }
  }
  return {
    json: argv.includes('--json'),
    check: argv.includes('--check'),
    registry: argv.includes('--registry'),
    models,
    ttl,
    timeoutMs,
    localTimeoutMs,
    writeDb: !argv.includes('--no-db'),
    evidencePath,
  };
}

/**
 * Resuelve el provider REAL de un id bare.
 *
 * El registry usa alias que no existen en `opencode.json` (`opencode-go` frente
 * a `opencode-go-A/B/C`). Por eso el prefijo se normaliza a su base
 * (`providerBaseId`) y se busca el provider del catalogo que la declare.
 */
function resolveProviderForBare(
  bare: string,
  preferredBase: string,
  providers: Record<string, ProviderConfig>,
): string | undefined {
  const declaring = Object.entries(providers).filter(([, provider]) =>
    Boolean(provider.models && bare in provider.models),
  );
  if (!declaring.length) return undefined;
  const byBase = declaring.find(([id]) => providerBaseId(id) === providerBaseId(preferredBase));
  if (byBase) return byBase[0];
  return declaring[0][0];
}

/**
 * Candidatos que el enforcer PODRIA imponer: los del registry que son
 * gratuitos, con o sin `health.status` favorable.
 *
 * Se incluyen los `unknown` a proposito: su estado escrito a mano no es
 * evidencia, y son justamente los que el probe puede CALIFICAR (o descalificar)
 * con una inferencia real. Si solo se sondeara lo que el registry ya declara
 * `available`, la evidencia nunca podria contradecirlo.
 */
function registryCandidates(): string[] {
  const registry = readJson<{
    models?: Record<
      string,
      { health?: { status?: string }; costPer1kTokens?: { input?: number; output?: number } }
    >;
  }>(`${ROOT}/config/model-health-registry.json`);
  if (!registry?.models) return [];
  return Object.entries(registry.models)
    .filter(([, model]) => {
      const isFree =
        (model.costPer1kTokens?.input ?? 0) === 0 && (model.costPer1kTokens?.output ?? 0) === 0;
      const status = model.health?.status;
      return isFree && (status === 'available' || status === 'unknown');
    })
    .map(([id]) => id);
}

async function resolveTargets(
  models: string[],
  includeRegistry: boolean,
  checkOnly: boolean,
  localOnly: boolean,
): Promise<Target[]> {
  const config = loadOpenCodeConfig();
  const providers = config?.provider ?? {};
  const active = activeModel();
  const targets: Target[] = [];

  const push = (provider: string, model: string, raw = false): void => {
    // raw=true: ids EXACTOS del server (LM Studio sirve ids namespaced como
    // `prism-ml/bonsai-27b` — recortarlos rompe la llamada).
    const bare = raw ? model : bareModelId(model);
    const key = provider ? `${provider}/${bare}` : bare;
    if (!targets.some((t) => t.key === key)) targets.push({ provider, model: bare, key });
  };

  const requested = [...models];
  const explicit = models.length > 0;
  // Descubrimiento local (GB-20261107): LM Studio sirve SOLO lo cargado
  // (cargá cualquier modelo, el probe lo encuentra); ollama aporta su activo.
  // Con modelos explicitos no descubre: el owner pidio exactamente esos.
  if (!explicit) {
    // El diagnóstico local no cambia el modelo elegido por la sesión del cliente.
    const activeOllama =
      active?.provider === 'ollama'
        ? active.model
        : localOnly && !checkOnly && providers.ollama?.models?.[DEFAULT_OLLAMA_MODEL]
          ? DEFAULT_OLLAMA_MODEL
          : null;
    for (const local of await discoverLocalModels(activeOllama)) {
      push(local.provider, local.modelId, local.provider === 'lm-studio');
    }
  }
  if (includeRegistry && !explicit) requested.push(...registryCandidates());
  if (requested.length === 0) {
    if (active && checkOnly) push(active.provider, active.model);
    return targets;
  }

  for (const raw of requested) {
    const value = raw.trim();
    if (!value) continue;
    const slash = value.indexOf('/');
    if (slash > 0) {
      const providerPart = value.slice(0, slash);
      const barePart = value.slice(slash + 1);
      if (providers[providerPart]) {
        push(providerPart, barePart, providerPart === 'lm-studio');
        continue;
      }
      // Alias de provider (el registry usa `opencode-go`, el catalogo
      // `opencode-go-C`): se resuelve por el mismo base.
      const resolved = resolveProviderForBare(barePart, providerPart, providers);
      if (resolved) {
        push(resolved, barePart);
        continue;
      }
      push(providerPart, barePart);
      continue;
    }
    // Id bare: se resuelve contra el catalogo de providers. El provider
    // activo manda si declara el modelo; si no, el primero que lo declare.
    const resolved =
      resolveProviderForBare(value, active?.provider ?? '', providers) ?? active?.provider ?? '';
    push(resolved, value);
  }

  // El modelo activo siempre se sondea cuando el destino no fue explicito:
  // es el que el stack esta usando y el que el enforcer decide cambiar.
  if (!explicit && active) push(active.provider, active.model);
  return targets;
}

/**
 * true si el provider es local (ollama, lm-studio en loopback).
 *
 * Un destino local no paga un timeout de RED: paga la CARGA del modelo desde
 * disco. Medido en esta maquina: `qwen2.5-coder:14b` tarda 30,9 s en frio
 * (carga desde NVMe) y 456 ms caliente. Con un timeout de red de 6 s el modelo
 * local nunca llegaria a responder y la evidencia local seria siempre
 * INDETERMINADA.
 */
function isLocalProvider(baseURL: string): boolean {
  return /https?:\/\/(127\.0\.0\.1|localhost|\[::1\]|0\.0\.0\.0)(:|\/|$)/i.test(baseURL);
}

async function probeTarget(
  target: Target,
  provider: ProviderConfig | undefined,
  key: string | null,
  timeoutMs: number,
  localTimeoutMs: number,
  remote: boolean,
): Promise<ProbeOutcome> {
  const checkedAt = new Date().toISOString();
  const started = Date.now();

  if (!provider) {
    // Un provider host CLI (codex, zcode, ...) no es un agujero de config: el
    // modelo activo se sirve por el CLI del host y la evidencia de servicio la
    // produce el doctor del host. Solo un provider que no es ni HTTP ni host
    // CLI conocido es un NOT_FOUND real.
    if (EXTERNAL_SUBSTRATE_PROVIDERS.has(target.provider)) {
      return {
        key: target.key,
        status: 'EXTERNAL_SUBSTRATE',
        responded: false,
        quota: false,
        detail: `modelo servido por el host CLI '${target.provider}' (fuera del HTTP de OpenCode); servicio verificado por el doctor del host`,
        latencyMs: 0,
        checkedAt,
      };
    }
    return {
      key: target.key,
      status: 'NOT_FOUND',
      responded: false,
      quota: false,
      detail: `provider '${target.provider}' no esta en opencode.json`,
      latencyMs: 0,
      checkedAt,
    };
  }

  const baseURL = providerBaseURL(provider);
  if (!baseURL) {
    return {
      key: target.key,
      status: 'NOT_FOUND',
      responded: false,
      quota: false,
      detail: 'el provider no declara baseURL',
      latencyMs: 0,
      checkedAt,
    };
  }

  // Un provider puede no necesitar credencial (ollama local, gateways con
  // auth propia). La ausencia de key NO es un fallo: se sondea igual y lo
  // decide la RESPUESTA (401 -> AUTH_FAILED).
  const url = `${baseURL.replace(/\/+$/, '')}/chat/completions`;
  const controller = new AbortController();
  // Un destino local paga la carga del modelo, no la latencia de la red.
  const budget = isLocalProvider(baseURL) ? localTimeoutMs : timeoutMs;
  const timer = setTimeout(() => controller.abort(), budget);
  try {
    if (!remote && target.provider === 'ollama') await requireLocalOllama(target.model);
    const res = await fetch(url, {
      redirect: 'error',
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        // El tier "go" de opencode exige un id de sesion para enrutar la
        // peticion; sin el, responde 400 MissingSessionID. Es sintetico y
        // sin contenido sensible (norma de probes remotos).
        'x-opencode-session': PROBE_SESSION_ID,
        ...providerHeaders(provider, key),
        'User-Agent': 'GentleVanguard-ModelInferenceProbe/1.0',
      },
      body: JSON.stringify({
        model: target.model,
        messages: [{ role: 'user', content: 'PING' }],
        ...(target.provider === 'lm-studio' && target.model === 'prism-ml/bonsai-27b'
          ? { reasoning_effort: 'none' }
          : {}),
        max_tokens: 1,
        stream: false,
      }),
      signal: controller.signal,
    });

    const latencyMs = Date.now() - started;
    if (!res.ok) {
      const text = await res.text();
      const classified = classifyProviderResponse(res.status, text);
      // La API raw NO es la ruta de consumo de los providers cliente (zen/go):
      // un límite de cuota de la API se verifica por el CLIENTE antes de
      // descalificar (regresión 2026-11-27: créditos free del cliente vivos
      // mientras la API reportaba FreeUsageLimitError).
      if (remote && shouldVerifyViaClient(classified.status, target.provider)) {
        const client = await verifyViaOpencodeClient(target, timeoutMs);
        if (client.served) {
          return {
            key: target.key,
            status: 'OK',
            responded: true,
            quota: false,
            detail: `${client.detail} (API raw: ${classified.status})`,
            latencyMs: client.latencyMs,
            checkedAt,
          };
        }
      }
      return {
        key: target.key,
        status: classified.status,
        responded: classified.responded,
        quota: classified.quota,
        detail: CLIENT_PATH_PROVIDERS.test(target.provider)
          ? `${classified.detail} — ruta de consumo = cliente OpenCode (cuota free del cliente es separada de la API raw)`
          : classified.detail,
        latencyMs,
        checkedAt,
      };
    }

    const payload = (await res.json().catch(() => null)) as {
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    } | null;
    return {
      key: target.key,
      status: 'OK',
      responded: true,
      quota: false,
      detail: 'inferencia real OK',
      latencyMs,
      checkedAt,
      promptTokens: payload?.usage?.prompt_tokens ?? 0,
      completionTokens: payload?.usage?.completion_tokens ?? 1,
    };
  } catch (error) {
    const classified = classifyProviderError(error);
    return {
      key: target.key,
      status: classified.status,
      responded: classified.responded,
      quota: classified.quota,
      detail: classified.detail,
      latencyMs: Date.now() - started,
      checkedAt,
    };
  } finally {
    clearTimeout(timer);
  }
}

/** true si dos ids `provider/model` apuntan al mismo slot de evidencia. */
function sameModelSlot(a: string, b: string): boolean {
  const split = (id: string): { provider: string; bare: string } => {
    const slash = id.indexOf('/');
    return slash > 0
      ? { provider: id.slice(0, slash), bare: id.slice(slash + 1).toLowerCase() }
      : { provider: '', bare: id.toLowerCase() };
  };
  const left = split(a);
  const right = split(b);
  if (left.bare !== right.bare) return false;
  if (!left.provider || !right.provider) return left.provider === right.provider;
  return providerBaseId(left.provider) === providerBaseId(right.provider);
}

/**
 * Registra la inferencia REAL en `token_usage`: el watchtower ya usa esa tabla
 * como prueba de exito reciente del proveedor. La fila lleva el id del probe
 * como session_id para no contaminar el budget de la sesion del agente.
 */
function recordUsage(outcomes: ProbeOutcome[]): number {
  const dbPath = `${ROOT}/.runtime/gentle-vanguard.db`;
  if (!existsSync(dbPath)) return 0;
  let db: Database.Database | undefined;
  try {
    const DatabaseCtor = _require('better-sqlite3') as typeof Database;
    db = new DatabaseCtor(dbPath);
    const insert = db.prepare(
      `INSERT INTO token_usage (session_id, prompt_tokens, completion_tokens, cost, model, timestamp)
       VALUES (?, ?, ?, 0, ?, datetime('now','localtime'))`,
    );
    let inserted = 0;
    for (const outcome of outcomes) {
      if (outcome.status !== 'OK') continue;
      insert.run(
        PROBE_SESSION_ID,
        outcome.promptTokens ?? 0,
        outcome.completionTokens ?? 1,
        outcome.key,
      );
      inserted += 1;
    }
    return inserted;
  } catch {
    return 0;
  } finally {
    db?.close();
  }
}

function writeEvidence(
  outcomes: ProbeOutcome[],
  ttlSeconds: number,
  targets: string[],
  path = inferenceEvidencePath(ROOT),
): string {
  const previous = loadInferenceEvidence(path);
  const results: Record<string, InferenceEvidenceEntry> = { ...(previous?.results ?? {}) };
  for (const outcome of outcomes) {
    const { key, ...entry } = outcome;
    // El mismo modelo puede haber sido sondeado bajo dos instancias del
    // catalogo (`opencode-go-A` y `opencode-go-C`). Son el MISMO slot: se
    // reemplaza la entrada anterior para no dejar dos (una vieja haria que un
    // exito reciente se lea como "sin veredicto").
    for (const existing of Object.keys(results)) {
      if (existing === key) continue;
      if (sameModelSlot(existing, key)) delete results[existing];
    }
    results[key] = entry;
  }
  const file: InferenceEvidenceFile = {
    version: INFERENCE_EVIDENCE_VERSION,
    generatedAt: new Date().toISOString(),
    ttlSeconds,
    targets,
    results,
  };
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(file, null, 2)}\n`, 'utf-8');
  return path;
}

export function verdictOf(outcomes: Array<Pick<ProbeOutcome, 'status' | 'responded'>>): {
  verdict: 'PASS' | 'FAIL' | 'UNKNOWN';
  degraded: boolean;
  okTargets: number;
  failedTargets: number;
} {
  // EXTERNAL_SUBSTRATE alcanza para el veredicto (el stack SI puede servir el
  // modelo activo, por el host CLI) pero marca degraded: la inferencia HTTP no
  // fue medida, el servicio lo acredita el doctor del host.
  const ok = outcomes.filter((o) => o.status === 'OK' || o.status === 'EXTERNAL_SUBSTRATE');
  const external = outcomes.some((o) => o.status === 'EXTERNAL_SUBSTRATE');
  const failed = outcomes.filter((o) => o.responded && o.status !== 'OK');
  const verdict = ok.length > 0 ? 'PASS' : failed.length > 0 ? 'FAIL' : 'UNKNOWN';
  return {
    verdict,
    degraded: (ok.length > 0 && failed.length > 0) || (external && failed.length === 0),
    okTargets: ok.length,
    failedTargets: failed.length,
  };
}

/** Informational only. A CLI classification never proves inference. */
export function externalDiagnostic(
  provider: string,
  entry: InferenceEvidenceEntry | undefined,
  ttl = DEFAULT_INFERENCE_TTL_SECONDS,
  now = Date.now(),
) {
  if (
    !EXTERNAL_SUBSTRATE_PROVIDERS.has(provider) ||
    (entry && entry.status !== 'EXTERNAL_SUBSTRATE')
  )
    return undefined;
  const age = entry ? now - Date.parse(entry.checkedAt) : NaN;
  return {
    classification: !entry
      ? 'missing'
      : !Number.isFinite(age) || age < 0
        ? 'invalid'
        : age > ttl * 1000
          ? 'expired'
          : 'fresh',
    inferenceMeasured: false,
    localRefresh: false,
  };
}

/** Shared with refresh-model-inference-evidence.ts for eligible local endpoints. */
export async function main(argv: string[] = process.argv.slice(2)): Promise<number> {
  clientVerificationsUsed = 0;
  const args = parseArgs(argv);
  const remote =
    argv.includes('--allow-remote') &&
    !argv.includes('--local-only') &&
    !args.registry &&
    args.models.length === 1;
  const resolved = await resolveTargets(
    args.models,
    args.registry && args.check,
    args.check,
    argv.includes('--local-only'),
  );
  const config = loadOpenCodeConfig();
  const providers = config?.provider ?? {};
  const targets = resolved.filter((t) => {
    if (args.check || remote) return true;
    if (t.provider === 'ollama' && /(?:-cloud|:cloud)$/i.test(t.model)) return false;
    const provider = providers[t.provider];
    if (!provider) return args.models.length > 0 && !argv.includes('--local-only');
    const url = providerBaseURL(provider);
    return (
      !!url &&
      permittedLocalTarget(
        t.provider,
        url,
        args.models.length > 0 && !argv.includes('--local-only'),
      )
    );
  });

  if (targets.length === 0) {
    const reason = argv.includes('--local-only')
      ? [
          'Sin objetivo local permitido.',
          ...(config?.disabled_providers?.includes('ollama')
            ? ['Ollama está deshabilitado por la configuración (disabled_providers).']
            : []),
          ...(args.models.length === 0
            ? [
                'La detección automática requiere un modelo activo de Ollama o un chat cargado en LM Studio.',
              ]
            : ['Revisá el proveedor y la URL local del modelo solicitado.']),
        ].join(' ')
      : 'sin objetivo permitido. Remoto manual requiere --model y --allow-remote';
    if (args.json) {
      log(
        JSON.stringify(
          {
            status: 'indeterminate',
            reason,
          },
          null,
          2,
        ),
      );
    } else {
      log(`[model-inference-probe] INDETERMINADO: ${reason}`);
    }
    return 2;
  }

  // ── Modo --check: NO sondea. Evalua la evidencia existente contra su TTL.
  if (args.check) {
    const path = args.evidencePath ?? inferenceEvidencePath(ROOT);
    const file = loadInferenceEvidence(path);
    const entries = targets.map((t) => {
      const entry = findInferenceEntry(file, t.key);
      const now = Date.now();
      return {
        target: t.key,
        verdict: evaluateInferenceEntry(entry, file?.ttlSeconds, now),
        external: providers[t.provider]
          ? undefined
          : externalDiagnostic(t.provider, entry, file?.ttlSeconds, now),
      };
    });
    // Misma regla que la sonda: un modelo cualificado alcanza; los fallos por
    // modelo siguen visibles en `entries`.
    const overall = entries.some((e) => e.verdict === 'PASS')
      ? 'PASS'
      : entries.some((e) => e.verdict === 'FAIL')
        ? 'FAIL'
        : 'UNKNOWN';
    if (args.json) {
      log(JSON.stringify({ mode: 'check', overall, entries, evidencePath: path }, null, 2));
    } else {
      for (const entry of entries) {
        log(`[model-inference-probe] ${entry.verdict.padEnd(7)} ${entry.target}`);
        if (entry.external)
          log(
            `[model-inference-probe] Host CLI (${entry.external.classification}): sin inferencia medida. --local-only no renueva esta evidencia. Consultar el doctor del host.`,
          );
      }
      log(
        `[model-inference-probe] evidencia -> ${path}` +
          (file ? ` (TTL ${file.ttlSeconds}s)` : ' (sin evidencia)'),
      );
    }
    return overall === 'FAIL' ? 1 : overall === 'PASS' ? 0 : 2;
  }

  // ── Modo sonda: inferencia real.
  if (argv.includes('--reuse-fresh')) {
    const file = loadInferenceEvidence(args.evidencePath ?? inferenceEvidencePath(ROOT));
    if (
      targets.every(
        (t) => evaluateInferenceEntry(findInferenceEntry(file, t.key), file?.ttlSeconds) === 'PASS',
      )
    ) {
      log(JSON.stringify({ cached: true, targets: targets.map((t) => t.key) }));
      return 0;
    }
  }
  const auth = loadAuthFile();

  // Los objetivos se sondean EN PARALELO: el peor caso lo marca el timeout mas
  // largo, no la suma. Con 2-3 modelos, la sesion de arranque no paga la suma.
  const outcomes: ProbeOutcome[] = await Promise.all(
    targets.map(async (target) => {
      const provider = providers[target.provider];
      const credential = provider ? detectAuthKey(target.provider, provider, auth) : null;
      return probeTarget(
        target,
        provider,
        credential?.key ?? null,
        args.timeoutMs,
        args.localTimeoutMs,
        remote,
      );
    }),
  );

  const evidencePath = writeEvidence(
    outcomes,
    args.ttl,
    targets.map((t) => t.key),
    args.evidencePath ?? undefined,
  );
  const recorded = args.writeDb ? recordUsage(outcomes) : 0;
  const { verdict: overall, degraded, okTargets, failedTargets } = verdictOf(outcomes);

  if (args.json) {
    log(
      JSON.stringify(
        {
          mode: 'probe',
          overall,
          degraded,
          okTargets,
          failedTargets,
          ttlSeconds: args.ttl,
          evidencePath,
          usageRecorded: recorded > 0,
          usageRows: recorded,
          results: outcomes.map((o) => ({
            model: o.key,
            status: o.status,
            responded: o.responded,
            quota: o.quota,
            latencyMs: o.latencyMs,
            detail: o.detail,
          })),
        },
        null,
        2,
      ),
    );
  } else {
    for (const outcome of outcomes) {
      const icon =
        outcome.status === 'OK'
          ? 'OK  '
          : outcome.status === 'EXTERNAL_SUBSTRATE'
            ? 'EXT '
            : 'FAIL';
      log(
        `[model-inference-probe] ${icon} ${outcome.key}: ${outcome.status}` +
          `${outcome.detail ? ` (${outcome.detail.slice(0, 120)})` : ''} ${outcome.latencyMs}ms`,
      );
    }
    log(`[model-inference-probe] evidencia -> ${evidencePath} (TTL ${args.ttl}s)`);
    if (recorded > 0) log('[model-inference-probe] inferencia registrada en token_usage');
    if (degraded) {
      const externo = outcomes.some((o) => o.status === 'EXTERNAL_SUBSTRATE');
      log(
        externo && failedTargets === 0
          ? `[model-inference-probe] DEGRADED: modelo activo en substrate host CLI (sin inferencia HTTP medida; servicio acreditado por el doctor del host)`
          : `[model-inference-probe] DEGRADED: ${okTargets} objetivo(s) OK, ${failedTargets} con error` +
              ' (cada fallo queda en la evidencia; el enforcer enruta a los que responden)',
      );
    }
  }

  if (overall === 'FAIL') return 1;
  if (overall === 'PASS') return 0;
  return 2;
}

const invokedDirectly = process.argv[1]?.split(/[\\/]/).pop() === 'model-inference-probe.ts';
if (invokedDirectly) {
  main()
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error: unknown) => {
      console.error(
        `[model-inference-probe] fatal: ${error instanceof Error ? error.message : String(error)}`,
      );
      process.exitCode = 2;
    });
}
