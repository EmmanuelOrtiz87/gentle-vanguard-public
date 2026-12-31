#!/usr/bin/env node
/**
 * mcp-call.ts — invocar un MCP "a demanda" SIN precargarlo en el host.
 *
 * POR QUE (2026-11-18)
 * -------------------------------------------------------------------------
 * Los MCP del stack tienen tres estados, y el tercero estaba roto:
 *
 *   - always-on  → el host lo carga al iniciar y paga su esquema en CADA turno.
 *   - on-demand  → declarado, pero sin camino para usarlo en la sesion.
 *   - disabled   → apagado por decision.
 *
 * Medido: el conjunto precargado son 37 tools y ~8.9k tokens de esquema por
 * turno. En cambio `rea` son 170 tools y ~109k tokens de esquema: activarlo
 * "a demanda" precargandolo multiplicaba por 12 el costo de cada turno. El
 * unico camino que habia era `npm run mcp:on-demand` (escribe la config del
 * host) + reiniciar la sesion: el server no se puede usar hasta el proximo
 * arranque, y mientras tanto carga el esquema entero.
 *
 * ESTE PUENTE lo resuelve: levanta el server por stdio, habla MCP con el
 * (initialize -> tools/list -> tools/call) y devuelve el resultado. El host
 * no lo declara, el contexto no crece, y funciona igual en cualquier host y
 * desde cualquier subagente o script.
 *
 * REGLAS
 *   - El comando sale SIEMPRE del registro canonico (`config/mcp-registry.json`)
 *     o de la superficie donde esta declarado. El stack no inventa comandos.
 *   - Si la politica dice `disabled-by-policy`, el puente se niega y explica.
 *   - Toda invocacion queda registrada en `.runtime/mcp-calls.jsonl`, con el
 *     nombre de tool en formato `mcp__<server>__<tool>`: asi la auditoria de
 *     uso (que mira los transcripts de los hosts) cuenta tambien las llamadas
 *     por el puente. Sin esto, el uso desde el puente seria invisible y
 *     "0 invocaciones" seria un cero falso.
 *
 * USO
 *   npm run mcp:call -- --server rea --list
 *   npm run mcp:call -- --server fetch-server --tool fetch --args '{"url":"https://example.com"}'
 *   npm run mcp:call -- --server harness --tool harness_loop_run --args '{}' --json
 */

import { publicDestination } from '../mcp/fetch-destination.js';
import type { ToolDefinition } from '../mcp/security-gateway/mcp-security-gateway.js';
import { approvedHash, reviewDefinitions, verifyCall } from './mcp-tool-pins.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runSync } from '../core/run-command.js';
import { activationFor, loadPolicy } from '../mcp/mcp-policy.js';
import { resolveRemoteOAuthToken } from '../mcp/mcp-inventory.js';
import { lookupCached, storeCached, recordCacheEvent } from './mcp-cache.js';

const ROOT = resolve(process.cwd());
const CALL_LOG = join(ROOT, '.runtime', 'mcp-calls.jsonl');

export interface ServerSpec {
  name: string;
  command: string;
  args: string[];
  source: 'registro' | 'canon';
  /** `http` = MCP remoto por HTTP (no se lanza por stdio). */
  transport?: 'stdio' | 'http';
  /** Endpoint del MCP remoto. Solo con transport=http. */
  url?: string;
  /** Variables de entorno que el servidor necesita. */
  env?: Record<string, string>;
  /**
   * Dependencia EXTERNA que el server necesita para servir.
   *
   * POR QUE (2026-11-18): `browse` responde 18 tools pero su modo MCP
   * (`browse mcp`) NO auto-arranca el relay local, al contrario que los
   * comandos CLI relay-backed (medido: `browse execute` lo arranca). Sin
   * relay, toda tool responde "relay is not reachable at 127.0.0.1:19988" y
   * se lee como "el server esta roto". El preflight lo verifica y ejecuta
   * el remedio declarado (el ciclo de vida sancionado del propio browse).
   */
  preflight?: PreflightSpec;
}

/** Verificacion de una dependencia externa + su remedio. */
export interface PreflightSpec {
  /** Comando que consulta si la dependencia esta lista. */
  check: { command: string; args?: string[]; readyExitCode?: number };
  /** Comando que deja la dependencia lista (idempotente). */
  remedy?: { command: string; args?: string[] };
  /** Que significa "no listo", en palabras del stack. */
  notReadyHint?: string;
  timeoutMs?: number;
}

/** Servidores que el host declara (host-managed): el stack no los administra. */
export function readCanonServers(root = ROOT): ServerSpec[] {
  const path = join(root, '.mcp.json');
  if (!existsSync(path)) return [];
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf-8')) as {
      mcpServers?: Record<string, { command?: string; args?: string[]; enabled?: boolean }>;
    };
    return Object.entries(parsed.mcpServers ?? {})
      .filter(([, v]) => v.enabled !== false)
      .map(([name, v]) => ({
        name,
        command: String(v.command ?? ''),
        args: v.args ?? [],
        source: 'canon' as const,
      }));
  } catch {
    return [];
  }
}

/** Registro canonico del stack: la fuente de verdad de los comandos. */
export function readRegistryServers(root = ROOT): ServerSpec[] {
  const path = join(root, 'config', 'mcp-registry.json');
  if (!existsSync(path)) return [];
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf-8')) as {
      servers?: Array<{
        name: string;
        command?: string;
        args?: string[];
        enabled?: boolean;
        transport?: string;
        url?: string;
        env?: Record<string, string>;
        preflight?: PreflightSpec;
      }>;
    };
    return (parsed.servers ?? [])
      .filter((s) => s.enabled !== false)
      .map((s): ServerSpec | null => {
        // Un MCP remoto se declara por `url`, no por comando: se llama igual,
        // pero por HTTP y sin levantar proceso.
        if (s.transport === 'remote' || s.transport === 'http') {
          return {
            name: s.name,
            command: '',
            args: [],
            source: 'registro',
            transport: 'http',
            url: s.url ?? '',
            env: s.env,
            preflight: s.preflight,
          };
        }
        if (typeof s.command !== 'string' || s.command.length === 0) return null;
        return {
          name: s.name,
          command: s.command,
          args: s.args ?? [],
          source: 'registro',
          env: s.env,
          preflight: s.preflight,
        };
      })
      .filter((s): s is ServerSpec => s !== null);
  } catch {
    return [];
  }
}

/** Resuelve un servidor por nombre (registro primero, canon despues). */
export function resolveServer(name: string, root = ROOT): ServerSpec | undefined {
  const all = [...readRegistryServers(root), ...readCanonServers(root)];
  const target = name.toLowerCase();
  return (
    all.find((s) => s.name.toLowerCase() === target) ??
    all.find((s) => s.name.toLowerCase().replace(/-/g, '') === target.replace(/-/g, '')) ??
    all.find((s) => s.name.toLowerCase().includes(target) || target.includes(s.name.toLowerCase()))
  );
}

/** El puente se niega si la politica apago la capacidad. */
export function policyRefusal(server: string, root = ROOT): string | undefined {
  const activation = activationFor(loadPolicy(root), server, 'repo');
  if (activation === 'disabled-by-policy') {
    return `${server} esta apagado por politica declarada (config/mcp-lifecycle-policy.json)`;
  }
  return undefined;
}

export interface PreflightResult {
  /** La dependencia esta lista (o no hace falta). */
  ok: boolean;
  /** El server declaraba un preflight. */
  declared: boolean;
  /** Se ejecuto el remedio. */
  remedyRan: boolean;
  /** Que paso, en palabras. */
  detail: string;
}

/**
 * Verifica (y repara) la dependencia externa de un server.
 *
 * REGLAS
 *   - El preflight es DECLARATIVO (viene del registro): el stack no inventa
 *     comandos de terceros.
 *   - El remedio se ejecuta solo si la dependencia NO esta lista, y solo si
 *     es idempotente: un remedio que rompe algo no se ejecuta a ciegas.
 *   - Si el remedio no la deja lista, se dice QUE FALTA y como se arregla:
 *     un fallo honesto vale mas que un error generico.
 */
export function runPreflight(spec: ServerSpec, root = ROOT): PreflightResult {
  const preflight = spec.preflight;
  if (!preflight) return { ok: true, declared: false, remedyRan: false, detail: 'sin preflight' };

  const timeout = preflight.timeoutMs ?? 30_000;
  const readyExit = preflight.check.readyExitCode ?? 0;

  const check = () =>
    runSync(preflight.check.command, preflight.check.args ?? [], { cwd: root, timeout });

  const first = check();
  if (first.status === readyExit) {
    return {
      ok: true,
      declared: true,
      remedyRan: false,
      detail: `dependencia lista (${preflight.check.command})`,
    };
  }

  if (!preflight.remedy) {
    return {
      ok: false,
      declared: true,
      remedyRan: false,
      detail:
        preflight.notReadyHint ??
        `la dependencia de ${spec.name} no esta lista (${preflight.check.command} salio ${first.status})`,
    };
  }

  const remedy = runSync(preflight.remedy.command, preflight.remedy.args ?? [], {
    cwd: root,
    timeout,
  });
  const second = check();
  if (second.status === readyExit) {
    return {
      ok: true,
      declared: true,
      remedyRan: true,
      detail: `dependencia reparada con ${preflight.remedy.command}`,
    };
  }
  return {
    ok: false,
    declared: true,
    remedyRan: true,
    detail:
      `la dependencia de ${spec.name} sigue sin estar lista: ` +
      `${preflight.check.command} salio ${second.status} (remedio: ${preflight.remedy.command} salio ${remedy.status})`,
  };
}

type ListPage = (cursor?: string) => Promise<{
  tools: Array<{
    name: string;
    inputSchema?: { properties?: Record<string, unknown>; required?: string[] };
  }>;
  nextCursor?: string;
}>;

interface InputSummary {
  name: string;
  fields: Array<{ name: string; type: string; required: boolean }>;
}

// Quote unusual names so punctuation cannot masquerade as an optional marker or separator.
function displayName(name: string) {
  return /^[a-zA-Z0-9_.-]+$/.test(name) ? name : JSON.stringify(name);
}

export function formatInputs(server: string, description: InputSummary) {
  const fields = description.fields.map(
    ({ name, required, type }) => displayName(name) + (required ? '' : '?') + ': ' + type,
  );
  return displayName(server) + '.' + displayName(description.name) + '(' + fields.join(', ') + ')';
}

export function formatCatalog(server: string, names: string[]) {
  return [displayName(server) + ' (' + names.length + ')', ...names.map(displayName)].join('\n');
}

/** Only summarize top-level inputs. Never print the raw schema, defaults or examples. */
export async function inspectCatalog(
  list: ListPage,
  describe?: string,
  visit?: (definition: ToolDefinition) => void,
) {
  let description: InputSummary | undefined;
  const names = new Set<string>();
  const cursors = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = await list(cursor);
    for (const definition of page.tools) {
      visit?.(definition);
      const { name, inputSchema } = definition;
      names.add(name);
      if (name !== describe) continue;
      const required = new Set(inputSchema?.required);
      const properties = inputSchema?.properties ?? {};
      const fields = [...new Set([...Object.keys(properties), ...required])].map((key) => {
        const spec = properties[key];
        const type = spec && typeof spec === 'object' && 'type' in spec ? spec.type : undefined;
        return {
          name: key,
          type:
            typeof type === 'string' &&
            /^(string|number|integer|boolean|object|array|null)$/.test(type)
              ? type
              : '?',
          required: required.has(key),
        };
      });
      description = { name, fields };
    }
    cursor = page.nextCursor;
    if (cursor === undefined) break;
    if (cursors.has(cursor) || cursors.size >= 99) throw Error('Catálogo MCP incompleto');
    cursors.add(cursor);
  } while (true);
  if (describe !== undefined && !description) throw Error('Operación ausente del catálogo MCP');
  return description ? { description } : { tools: names.size, toolNames: [...names] };
}

export async function listedNames(list: ListPage) {
  return (await inspectCatalog(list)).toolNames ?? [];
}

export interface CallOutcome {
  candidate?: Record<string, string>;
  server: string;
  tool?: string;
  tools?: number;
  toolNames?: string[];
  description?: InputSummary;
  ok: boolean;
  isError?: boolean;
  ms: number;
  content?: unknown;
  error?: string;
  /** true cuando el resultado vino del cache read-only (no se ejecutó la tool). */
  fromCache?: boolean;
  /** Edad del resultado cacheado en ms (solo con fromCache). */
  cacheAgeMs?: number;
}

// Only fixed labels may enter the usage log. Tool messages can contain user code.
function codegraphFailure(entry: Record<string, unknown>) {
  if (entry.server !== 'codegraph' || entry.ok !== false) return undefined;
  if (!entry.isError) return 'bridge-error';
  if (Array.isArray(entry.content)) {
    for (const part of entry.content) {
      if (typeof part?.text !== 'string') continue;
      if (/^(?:Error: )?task must be a non-empty string/.test(part.text)) return 'invalid-task';
      if (/^(?:Error: )?symbol must be a non-empty string/.test(part.text)) return 'invalid-symbol';
    }
  }
  return 'tool-error';
}

/** Registra la invocacion en el log que lee la auditoria de uso. */
export function recordCall(entry: Record<string, unknown>, logPath = CALL_LOG): void {
  try {
    mkdirSync(join(logPath, '..'), { recursive: true });
    // El sobre es COMPATIBLE con el detector de invocaciones (`tool_use` +
    // `name`), el mismo que lee los transcripts de los hosts: asi la llamada
    // por el puente cuenta en la auditoria de uso sin un segundo detector que
    // pueda contar distinto. Sin esto, "0 invocaciones" seria un cero falso.
    const envelope = {
      at: entry.at,
      via: 'bridge',
      type: 'assistant',
      content: [{ type: 'tool_use', id: `bridge-${entry.server}`, name: entry.tool, input: {} }],
      server: entry.server,
      ms: entry.ms,
      fromCache: typeof entry.fromCache === 'boolean' ? entry.fromCache : undefined,
      isError: entry.isError,
      failureKind: codegraphFailure(entry),
      ok: entry.ok,
    };
    appendFileSync(logPath, `${JSON.stringify(envelope)}\n`, 'utf-8');
  } catch {
    /* perder un registro de uso no puede romper la llamada */
  }
}

/** Accept only the two observed aliases. Never replace an explicit canonical argument. */
export function canonicalToolArgs(
  server: string,
  tool: string,
  args: Record<string, unknown>,
): Record<string, unknown> {
  if (server !== 'codegraph' || !args || typeof args !== 'object') return args;
  if (tool === 'codegraph_context' && !Object.hasOwn(args, 'task')) {
    const { query, ...rest } = args;
    if (typeof query === 'string' && query.trim()) return { ...rest, task: query };
  }
  if (tool === 'codegraph_callers' && !Object.hasOwn(args, 'symbol')) {
    const { name, ...rest } = args;
    if (typeof name === 'string' && name.trim()) return { ...rest, symbol: name };
  }
  return args;
}

/** Conecta al server y ejecuta tools/list (y opcionalmente tools/call). */
export async function callServer(
  spec: ServerSpec,
  options: {
    tool?: string;
    describe?: string;
    args?: Record<string, unknown>;
    timeoutMs?: number;
    oauthHome?: string;
    /** Sonda directa. No consume ni sustituye lecturas en caché. */
    direct?: boolean;
    review?: boolean;
  },
  root = ROOT,
): Promise<CallOutcome> {
  const started = Date.now();
  if (
    options.describe !== undefined &&
    (!options.describe.trim() || options.tool !== undefined || options.args !== undefined)
  ) {
    return {
      server: spec.name,
      ok: false,
      ms: 0,
      error: 'Usá --describe con un nombre y sin --tool ni --args',
    };
  }
  const refusal = policyRefusal(spec.name, root);
  const fingerprint = options.tool ? approvedHash(root, spec.name, options.tool) : undefined;
  if (refusal || (options.tool !== undefined && (!fingerprint || options.review))) {
    return {
      server: spec.name,
      tool: options.tool,
      ok: false,
      ms: 0,
      error: refusal ?? 'Herramienta MCP sin aprobación',
    };
  }
  const args = canonicalToolArgs(
    spec.name,
    options.tool ?? '',
    options.args === undefined ? {} : options.args,
  );
  const oauthToken =
    spec.transport === 'http'
      ? await resolveRemoteOAuthToken(spec.name, { serverUrl: spec.url, home: options.oauthHome })
      : undefined;
  // Un MCP remoto (transport=http) se habla por HTTP: no se levanta proceso.
  // El SDK exige el mismo handshake (initialize -> tools/list -> tools/call).
  const transport =
    spec.transport === 'http'
      ? new StreamableHTTPClientTransport(new URL(spec.url ?? ''), {
          requestInit: oauthToken
            ? { headers: { Authorization: `Bearer ${oauthToken}` } }
            : undefined,
        })
      : new StdioClientTransport({
          command: spec.command,
          args: spec.args,
          cwd: ROOT,
          stderr: 'ignore',
          env: spec.env ? { ...(process.env as Record<string, string>), ...spec.env } : undefined,
        });
  const client = new Client({ name: 'gv-mcp-call', version: '1.0.0' }, { capabilities: {} });
  try {
    await client.connect(transport);
    const definitions: ToolDefinition[] = [];
    if (!options.tool || !fingerprint) {
      const catalog = await inspectCatalog(
        (cursor) => client.listTools(cursor === undefined ? undefined : { cursor }),
        options.describe,
        options.review ? (definition) => definitions.push(definition) : undefined,
      );
      return {
        server: spec.name,
        ...catalog,
        ...(options.review ? { candidate: reviewDefinitions(definitions) } : {}),
        ok: true,
        ms: Date.now() - started,
      };
    }
    await inspectCatalog(
      (cursor) => client.listTools(cursor === undefined ? undefined : { cursor }),
      undefined,
      (definition) => {
        if (definition.name === options.tool) definitions.push(definition);
      },
    );
    verifyCall(definitions, fingerprint, args);
    if (spec.name === 'fetch-server' && options.tool === 'fetch_url')
      await publicDestination(args.url);
    const cacheInput = { fingerprint, args };
    if (!options.direct) {
      const cached = lookupCached<CallOutcome>(spec.name, options.tool, cacheInput, root);
      if (cached) {
        recordCacheEvent('hit', spec.name, options.tool, cached.outcome.ms ?? 0, root);
        return {
          ...cached.outcome,
          fromCache: true,
          cacheAgeMs: cached.ageMs,
          ms: Date.now() - started,
        };
      }
    }
    const result = (await client.callTool({
      name: options.tool,
      arguments: args,
    })) as { isError?: boolean; content?: unknown };
    const outcome: CallOutcome = {
      server: spec.name,
      tool: options.tool,
      ok: !result.isError,
      isError: result.isError,
      content: result.content,
      ms: Date.now() - started,
    };
    // Solo resultados OK y tools en la política quedan cacheados (los errores
    // nunca: un fallo transitorio cacheado mentiría durante todo el TTL).
    if (!options.direct) storeCached(spec.name, options.tool, cacheInput, outcome, root);
    return outcome;
  } catch (err) {
    return {
      server: spec.name,
      tool: options.tool,
      ok: false,
      ms: Date.now() - started,
      error: String(err).slice(0, 400),
    };
  } finally {
    try {
      await client.close();
    } catch {
      /* cierre best-effort */
    }
  }
}

function argOf(name: string): string | undefined {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  if (hit) return hit.slice(name.length + 3);
  const idx = process.argv.indexOf(`--${name}`);
  if (idx >= 0 && process.argv[idx + 1] && !process.argv[idx + 1].startsWith('--')) {
    return process.argv[idx + 1];
  }
  return undefined;
}

/** --args - permite pasar JSON por stdin sin perder comillas entre PowerShell y npm. */
export function parseToolArgs(raw: string, stdin: () => string): Record<string, unknown> {
  const source = raw === '-' ? stdin() : raw;
  const value: unknown = JSON.parse(source.replace(/^\uFEFF/, ''));
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('se espera un objeto JSON');
  }
  return value as Record<string, unknown>;
}

async function main(): Promise<void> {
  const server = argOf('server');
  const tool = argOf('tool');
  const rawArgs = argOf('args');
  const describe = argOf('describe');
  const flags = process.argv.slice(2).map((arg) => arg.split('=', 1)[0]);
  if (
    flags.includes('--describe') &&
    (!describe?.trim() || flags.some((flag) => ['--list', '--tool', '--args'].includes(flag)))
  ) {
    console.error('Usá --describe <nombre> sin --list, --tool ni --args');
    process.exit(2);
  }
  const asJson = process.argv.includes('--json');
  const listOnly = process.argv.includes('--list') || !tool;

  if (!server) {
    console.error(
      'uso: npm run mcp:call -- --server <nombre> [--tool <tool> --args <json|-> | --list | --describe <nombre>] [--json]',
    );
    process.exit(2);
  }

  const spec = resolveServer(server);
  if (!spec || (tool && spec.name !== server)) {
    console.error(
      `no hay entrada canonica para "${server}" (config/mcp-registry.json ni .mcp.json). El stack no inventa comandos.`,
    );
    process.exit(2);
  }
  if (spec.transport === 'http' && !spec.url) {
    console.error(`[mcp-call] ${spec.name} es remoto pero no declara url`);
    process.exit(2);
  }

  const refusal = policyRefusal(spec.name);
  if (refusal) {
    console.error(`[mcp-call] ${refusal}`);
    process.exit(1);
  }

  let args: Record<string, unknown> = {};
  if (flags.includes('--args')) {
    try {
      if (rawArgs === '-' && process.stdin.isTTY) throw new Error('falta la entrada');
      args = parseToolArgs(rawArgs ?? '', () => readFileSync(0, 'utf8'));
    } catch {
      console.error(
        '--args requiere un objeto JSON válido. En PowerShell usá una tubería con --args -',
      );
      process.exit(2);
    }
  }

  // Invocar o describir una herramienta no autoriza a reparar dependencias.
  const preflight = runPreflight(
    (tool || describe) && spec.preflight
      ? { ...spec, preflight: { ...spec.preflight, remedy: undefined } }
      : spec,
  );
  if (preflight.declared && !preflight.ok) {
    console.error(`[mcp-call] ${spec.name}: ${preflight.detail}`);
    process.exit(1);
  }

  const outcome = await callServer(
    spec,
    describe ? { describe } : { tool: listOnly ? undefined : tool, args },
  );

  // El log usa el prefijo `mcp__<server>__<tool>`: la auditoria de uso lo
  // reconoce como invocacion de ese servidor. Solo se registran llamadas a
  // tools: un `tools/list` es una sonda de capacidad, no uso de negocio, y
  // contarlo infla la medida.
  if (!listOnly) {
    recordCall({
      at: new Date().toISOString(),
      tool: `mcp__${spec.name}__${tool}`,
      server: spec.name,
      via: 'bridge',
      ms: outcome.ms,
      fromCache: outcome.fromCache === true,
      isError: outcome.isError ?? false,
      content: outcome.content,
      ok: outcome.ok,
    });
  }

  if (asJson) {
    console.log(JSON.stringify(outcome, null, 2));
  } else if (!outcome.ok) {
    console.error(`[mcp-call] ${spec.name}: ${outcome.error ?? 'la tool fallo'}`);
    // Un MCP remoto con OAuth responde 401 sin credencial: eso NO es un fallo
    // del stack, es lo esperado (la politica lo declara). Decirlo evita que
    // un 401 se lea como "el servidor esta roto".
    if (spec.transport === 'http' && /401|Authentication failed/i.test(outcome.error ?? '')) {
      console.error(
        `[mcp-call] ${spec.name} es remoto y exige credencial OAuth: el token vive en el cliente, no en el stack.`,
      );
    }
    const content = outcome.content as Array<{ type?: string; text?: string }> | undefined;
    if (Array.isArray(content)) {
      for (const item of content) {
        if (item.type === 'text' && item.text) console.error(item.text);
      }
    }
  } else if (outcome.description && !flags.includes('--verbose')) {
    console.log(formatInputs(spec.name, outcome.description));
  } else if (outcome.description) {
    console.log(
      `[mcp-call] ${spec.name}.${outcome.description.name} · campos de entrada de primer nivel`,
    );
    if (!outcome.description.fields.length) console.log('  Sin campos explícitos');
    for (const field of outcome.description.fields)
      console.log(
        `  - ${field.name} (${field.type}, ${field.required ? 'obligatorio' : 'opcional'})`,
      );
  } else if (listOnly && !flags.includes('--verbose')) {
    console.log(formatCatalog(spec.name, outcome.toolNames ?? []));
  } else if (listOnly) {
    console.log(`[mcp-call] ${spec.name} expone ${outcome.tools} tools (sin precargar en el host)`);
    for (const name of outcome.toolNames ?? []) console.log(`  - ${name}`);
  } else {
    if (outcome.fromCache) {
      const ageSec = Math.round((outcome.cacheAgeMs ?? 0) / 1000);
      console.log(
        `[mcp-call] ${spec.name}.${outcome.tool} → CACHED (edad ${ageSec}s, sin volver a ejecutar la herramienta)`,
      );
    } else {
      console.log(`[mcp-call] ${spec.name}.${outcome.tool} → ${outcome.ms}ms`);
    }
    const content = outcome.content as Array<{ type?: string; text?: string }> | undefined;
    if (Array.isArray(content)) {
      for (const item of content) {
        if (item.type === 'text' && item.text) console.log(item.text);
      }
    } else if (outcome.content !== undefined) {
      console.log(JSON.stringify(outcome.content, null, 2));
    }
  }
  // `process.exit()` con el pool HTTP de undici abierto rompe libuv
  // (Assertion failed: UV_HANDLE_CLOSING, exit 3221226505) en Windows. Para un
  // servidor remoto hay que dejar que el event loop termine solo: se fija
  // `exitCode` y se sale de forma natural.
  if (spec.transport === 'http') {
    process.exitCode = outcome.ok ? 0 : 1;
    return;
  }
  process.exit(outcome.ok ? 0 : 1);
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/'))) {
  void main();
}
