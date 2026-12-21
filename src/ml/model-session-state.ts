import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, renameSync, unlinkSync, writeFileSync, readdirSync, existsSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { readJsonOrNull } from '../core/json-io.js';

// Señales opcionales. Una instalación, un directorio o el nombre del proveedor
// no identifican una conversación. Mantener los prefijos de Codex y OpenCode.
const hosts = [
  ['codex', 'CODEX_THREAD_ID', 'CODEX_SESSION_ID'],
  ['opencode', 'OPENCODE_SESSION_ID'],
  ['zcode', 'ZCODE_SESSION_ID'],
  ['minimax', 'MINIMAX_SESSION_ID'],
  ['copilot', 'COPILOT_SESSION_ID', 'GITHUB_COPILOT_SESSION_ID', 'COPILOT_AGENT_SESSION_ID'],
  ['antigravity', 'ANTIGRAVITY_SESSION_ID', 'ANTIGRAVITY_CONVERSATION_ID'],
  ['kimi', 'KIMI_SESSION_ID', 'KIMI_CODE_SESSION_ID'],
  ['qoder', 'QODER_SESSION_ID'],
] as const;

/** Entorno parcial por comando para puentes que ya conocen la conversación.
 * El identificador proviene del cliente, nunca del texto de un mensaje. */
export function modelConversationEnv(host: (typeof hosts)[number][0], conversationId: string) {
  const entry = hosts.find(([kind]) => kind === host);
  const id = conversationId.trim();
  if (!entry || !id || id.includes('\0')) throw new Error('Conversación sin identidad válida');
  // El padre puede tener otro host activo o una selección explícita propia.
  return {
    GV_MODEL_SESSION_ID: undefined,
    GV_MINIMAX_CHAT_KEY: undefined,
    GV_OPENCODE_CHAT_KEY: undefined,
    GV_COPILOT_CHAT_KEY: undefined,
    GV_QODER_CHAT_KEY: undefined,
    GV_ACTIVE_TOOL: host,
    [entry[1]]: id,
  };
}

export function modelSessionScope(env: NodeJS.ProcessEnv = process.env) {
  const explicit = env.GV_MODEL_SESSION_ID?.trim();
  const host = env.GV_ACTIVE_TOOL;
  // OpenCode hereda la sesión del launcher incluso al crear otro chat.
  // El plugin v2 la sustituye únicamente si recibió una clave válida.
  if (host === 'minimax' || host === 'opencode' || host === 'copilot' || host === 'qoder') {
    const key = env['GV_' + host.toUpperCase() + '_CHAT_KEY'];
    if ((!explicit || host === 'opencode') && key && /^[a-f0-9]{64}$/.test(key))
      return { kind: host, id: key, prehashed: true };
  }
  if (explicit) return { kind: 'session', id: explicit };
  const signals: { kind: (typeof hosts)[number][0]; id: string }[] = [];
  for (const [kind, ...keys] of hosts) {
    for (const key of keys) {
      const id = env[key]?.trim();
      if (!id) continue;
      signals.push({ kind, id });
      break;
    }
  }
  const [first] = signals;
  if (signals.length === 1 && first) return first;
  if (signals.length > 1) {
    const active = signals.find(
      (signal) => signal.kind === env.GV_ACTIVE_TOOL?.trim().toLowerCase(),
    );
    if (active) return active;
    // Un host anidado puede heredar otra señal. No unir dos conversaciones
    // distintas por compartir solo el padre o la identidad del stack.
    return { kind: 'nested', id: JSON.stringify(signals) };
  }
  // El arranque genera GV_SESSION_ID con precisión de segundos. Si ya se
  // aisló el árbol antes de ese paso, conservarlo incluso en inicios simultáneos.
  const inherited = env.GV_MODEL_RUN_ID?.trim();
  if (inherited) return { kind: 'process', id: inherited };
  const stack =
    env.GV_MODEL_STACK_ID?.trim() ||
    env.GV_SESSION_ID?.trim() ||
    env.GENTLE_VANGUARD_SESSION_ID?.trim();
  if (stack) return { kind: 'stack', id: stack };
  // El entorno pertenece a este proceso. Los hijos heredan el mismo ámbito
  // sin tocar perfiles del usuario, archivos de configuración ni otras consolas.
  const id = randomUUID();
  env.GV_MODEL_RUN_ID = id;
  return { kind: 'process', id };
}

/** El ciclo de vida genera un GV_SESSION_ID nuevo incluso al entrar desde otro host. */
export function bindModelSession(env: NodeJS.ProcessEnv = process.env) {
  const scope = modelSessionScope(env);
  if (scope.kind === 'stack') env.GV_MODEL_STACK_ID = scope.id;
}

/** Los identificadores del host nunca se interpretan como rutas. */
export function modelStatePath(root: string, env: NodeJS.ProcessEnv = process.env): string {
  const scope = modelSessionScope(env);
  const { kind, id } = scope;
  const key =
    'prehashed' in scope && scope.prehashed
      ? id
      : createHash('sha256')
          .update(kind + ':' + id)
          .digest('hex');
  return join(root, '.runtime', 'model-sessions', key, 'model-active.json');
}

export function modelHealthPath(root: string) {
  return join(dirname(modelStatePath(root)), 'model-health.json');
}

type Selection = { model: string; provider: string };
type Receipt = { host: string; proof: string };

function proof(host: string, folder: string, value: Selection) {
  return createHash('sha256')
    .update([host, basename(folder), fingerprint(value)].join(':'))
    .digest('hex');
}

function fingerprint(value: Selection) {
  return createHash('sha256')
    .update(JSON.stringify([value.provider, value.model]))
    .digest('hex');
}

// A successful read under the same native identity is the only observation.
// The audit itself must never produce evidence or claim the signal came from a GUI.
export function observeSelection(
  file: string,
  value: Selection,
  env: NodeJS.ProcessEnv = process.env,
) {
  if (!value.model || !value.provider || env.GV_MODEL_BRIDGE === '1') return;
  const host = modelSessionScope({ ...env }).kind;
  if (!hosts.some(([name]) => name === host)) return;
  const folder = dirname(resolve(file));
  const root = resolve(folder, '../../..');
  if (resolve(file) !== modelStatePath(root, env)) return;
  const target = join(folder, 'selector-read.json');
  const digest = proof(host, folder, value);
  const previous = readJsonOrNull<Receipt>(target);
  if (previous?.host === host && previous.proof === digest) return;
  try {
    writeAtomic(target, { host, proof: digest });
  } catch {
    // Diagnostics cannot stop model selection or expose a path or conversation.
    console.warn('[selector] No se pudo registrar la lectura local');
  }
}

export function selectorReadbacks(root: string) {
  return selectorContinuity(root).map(({ host, matchingScopes, distinctSelections }) => ({
    host,
    matchingScopes,
    distinctSelections,
  }));
}

export const continuityPromptLimit = 20;

function emptyContinuity() {
  return {
    started: 0,
    suggested: 0,
    maxPrompts: 0,
    reachedPromptLimit: 0,
    suggestedBeforeLimit: 0,
  };
}

/** Count continuity markers only where the selector receipt still matches this scope. */
export function selectorContinuity(root: string) {
  const dir = join(root, '.runtime', 'model-sessions');
  const groups = new Map<string, string[]>(hosts.map(([host]) => [host, []]));
  const markers = new Map<string, ReturnType<typeof emptyContinuity>>();
  if (existsSync(dir)) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory() || !/^[a-f0-9]{64}$/.test(entry.name)) continue;
      const folder = join(dir, entry.name);
      const receipt = readJsonOrNull<Receipt>(join(folder, 'selector-read.json'));
      if (!receipt || !groups.has(receipt.host)) continue;
      const current = readJsonOrNull<Selection>(join(folder, 'model-active.json'));
      if (
        typeof current?.model !== 'string' ||
        typeof current.provider !== 'string' ||
        !current.model ||
        !current.provider
      )
        continue;
      if (receipt.proof !== proof(receipt.host, folder, current)) continue;
      groups.get(receipt.host)?.push(fingerprint(current));
      const continuity = join(folder, 'continuity');
      if (!existsSync(join(continuity, 'started'))) continue;
      const counts = markers.get(receipt.host) ?? emptyContinuity();
      const slots = new Set(
        readdirSync(continuity, { withFileTypes: true })
          .filter((slot) => slot.isFile())
          .map((slot) => slot.name),
      );
      let prompts = 0;
      for (let i = 1; i <= continuityPromptLimit; i++) {
        if (slots.has(String(i))) prompts++;
      }
      counts.started++;
      counts.maxPrompts = Math.max(counts.maxPrompts, prompts);
      if (prompts === continuityPromptLimit) counts.reachedPromptLimit++;
      if (slots.has('suggested')) {
        counts.suggested++;
        if (prompts < continuityPromptLimit) counts.suggestedBeforeLimit++;
      }
      markers.set(receipt.host, counts);
    }
  }
  return Array.from(groups, ([host, reads]) => ({
    host,
    matchingScopes: reads.length,
    distinctSelections: new Set(reads).size,
    remainingForTwo: Math.max(0, 2 - reads.length),
    continuity: markers.get(host) ?? emptyContinuity(),
  }));
}

export function readSelection(file: string) {
  const value = readJsonOrNull<{ model?: unknown; provider?: unknown }>(file);
  if (typeof value?.model === 'string' && typeof value.provider === 'string') {
    const selection = { model: value.model, provider: value.provider };
    observeSelection(file, selection);
    return selection;
  }
  return undefined;
}

/** El lector ve la decisión anterior o la nueva completa. */
export function saveSelection<T extends { model: string; provider: string }>(
  file: string,
  state: T,
) {
  mkdirSync(dirname(file), { recursive: true });
  writeAtomic(file, state);
}

function writeAtomic(file: string, state: unknown) {
  const tmp = file + '.' + randomUUID() + '.tmp';
  writeFileSync(tmp, JSON.stringify(state, null, 2), { flag: 'wx' });
  try {
    renameSync(tmp, file);
  } catch (error) {
    unlinkSync(tmp);
    throw error;
  }
}
