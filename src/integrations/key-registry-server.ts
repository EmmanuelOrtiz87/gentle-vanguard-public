#!/usr/bin/env node
/**
 * Key Registry Service — endpoint local para las apps del stack.
 *
 * Endpoints (solo 127.0.0.1):
 *   GET  /health → { ok, service, providers: n }
 *   GET  /keys   → { providers: [{ id, label, configured, source }] }
 *   POST /llm    → { provider, prompt, system?, model? } → { text, provider, model }
 *
 * El proxy /llm existe para que la key NUNCA llegue al navegador: la app manda
 * el prompt y el stack resuelve la key y llama al provider. Eso también elimina
 * el procedimiento repetido de pegar la key en cada app.
 *
 * Uso: node --import tsx src/integrations/key-registry-server.ts [--port 3045]
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { pathToFileURL } from 'node:url';
import { resolveProviderKey, resolveProviderKeyStatuses } from './key-registry.js';

const DEFAULT_PORT = 3045;
const HOST = '127.0.0.1';

function readPort(): number {
  const argIndex = process.argv.indexOf('--port');
  const fromArg = argIndex >= 0 ? Number(process.argv[argIndex + 1]) : NaN;
  const fromEnv = Number(process.env.GV_KEY_REGISTRY_PORT ?? NaN);
  return Number.isFinite(fromArg) && fromArg > 0
    ? fromArg
    : Number.isFinite(fromEnv) && fromEnv > 0
      ? fromEnv
      : DEFAULT_PORT;
}

const ACADEMY = new Set(['http://127.0.0.1:4173', 'http://localhost:4173']);
const MAX_BODY_BYTES = 64 * 1024;

function authorize(req: IncomingMessage, res: ServerResponse, health: boolean): boolean {
  const port = req.socket.localPort;
  const host = req.headers.host?.toLowerCase();
  const origin = req.headers.origin;
  res.setHeader('Vary', 'Origin');
  if (
    req.headersDistinct.host?.length !== 1 ||
    (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`)
  )
    return false;
  // La sonda del lanzador no tiene Origin. Las demás rutas son solo para Academy.
  if (!origin || !ACADEMY.has(origin)) return health && origin === undefined;
  res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'content-type');
  return true;
}

function json(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(payload);
}

async function readBody(req: IncomingMessage) {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length;
    if (bytes > MAX_BODY_BYTES) {
      req.resume();
      return { status: 413 } as const;
    }
    chunks.push(chunk);
  }
  let value: unknown;
  try {
    value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    return { status: 400 } as const;
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { status: 400 } as const;
  const {
    provider = 'gemini',
    prompt,
    system,
    model = 'gemini-2.0-flash',
  } = value as Record<string, unknown>;
  if (
    typeof provider !== 'string' ||
    provider.toLowerCase() !== 'gemini' ||
    typeof prompt !== 'string' ||
    !prompt.trim() ||
    (system !== undefined && typeof system !== 'string') ||
    typeof model !== 'string' ||
    !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(model)
  ) {
    return { status: 400 } as const;
  }
  return { status: 200, prompt: prompt.trim(), system, model } as const;
}

/** Llama a Gemini con la key del stack (la app nunca la ve). */
async function callGemini(
  fetch: typeof globalThis.fetch,
  key: string,
  prompt: string,
  system: string | undefined,
  model: string,
): Promise<string | null> {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
    redirect: 'error',
    signal: AbortSignal.timeout(110000),
    body: JSON.stringify({
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
    }),
  });
  if (res.status === 401 || res.status === 403) return null;
  if (!res.ok) throw new Error(`provider respondió ${res.status}`);
  const data = (await res.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  };
  const text = data.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('') ?? '';
  return text.trim();
}

interface Dependencies {
  resolve: typeof resolveProviderKey;
  statuses: typeof resolveProviderKeyStatuses;
  fetch: typeof globalThis.fetch;
}

export function createKeyRegistryServer(deps: Dependencies) {
  return createServer(async (req, res) => {
    const url = (req.url ?? '/').split('?')[0];
    const health = req.method === 'GET' && url === '/health';
    if (!authorize(req, res, health)) return json(res, 403, { error: 'acceso denegado' });
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }
    try {
      if (health) {
        const statuses = deps.statuses();
        return json(res, 200, {
          ok: true,
          service: 'key-registry',
          providers: statuses.filter((s) => s.configured).length,
          total: statuses.length,
        });
      }
      if (req.method === 'GET' && url === '/keys') {
        const providers = deps
          .statuses()
          .map(({ id, label, configured, source }) => ({ id, label, configured, source }));
        return json(res, 200, { providers });
      }
      if (req.method === 'POST' && url === '/llm') {
        if (
          req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json'
        ) {
          return json(res, 415, { error: 'se requiere application/json' });
        }
        const body = await readBody(req);
        if (body.status !== 200) return json(res, body.status, { error: 'solicitud inválida' });
        const provider = 'gemini';
        const resolved = deps.resolve(provider);
        if (!resolved) return json(res, 409, { error: 'sin clave para Gemini', provider });
        const { model, prompt, system } = body;
        if (model.includes(resolved.key)) return json(res, 400, { error: 'modelo inválido' });
        const text = await callGemini(deps.fetch, resolved.key, prompt, system, model);
        if (text === null) return json(res, 403, { error: 'acceso denegado' });
        if (text.includes(resolved.key)) {
          return json(res, 502, { error: 'respuesta no válida' });
        }
        return json(res, 200, { text, provider, model, source: resolved.source });
      }
      json(res, 404, { error: 'ruta desconocida' });
    } catch {
      // El mensaje de un proveedor o del resolvedor puede contener credenciales.
      json(res, 502, { error: 'no se pudo completar la consulta' });
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const server = createKeyRegistryServer({
    resolve: resolveProviderKey,
    statuses: resolveProviderKeyStatuses,
    fetch,
  });
  const port = readPort();
  server.on('error', (error: NodeJS.ErrnoException) => {
    if (error.code === 'EADDRINUSE') {
      console.error(`[key-registry] el puerto ${port} ya está en uso — ¿hay otra instancia?`);
      process.exit(1);
    }
    console.error('[key-registry] error del servidor', error.code);
    process.exit(1);
  });
  server.listen(port, HOST, () => {
    console.log(`[key-registry] escuchando en http://${HOST}:${port}`);
  });

  const shutdown = (): void => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 1500).unref();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
