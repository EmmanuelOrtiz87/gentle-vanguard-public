#!/usr/bin/env node
/**
 * mp-bridge/worker.ts — MercadoPago Checkout Bridge (P0-#2 del plan de evolución).
 *
 * Puente serverless entre la landing estática (GitHub Pages) y la API de
 * MercadoPago. Mantiene el ACCESS_TOKEN del lado servidor (nunca llega al
 * navegador) y recibe los webhooks de pago para registrar la venta.
 *
 * Formato: Cloudflare Worker (fetch handler + env bindings). También corre en
 * modo local para dev/tests: `node --import tsx src/mp-bridge/worker.ts` con
 * las mismas env vars (MP_ACCESS_TOKEN, MP_PUBLIC_KEY, MP_BRIDGE_SECRET).
 *
 * Endpoints:
 *   POST /api/mp/preference  — crea una preferencia Checkout Pro (server-side)
 *   POST /api/mp/webhook     — Webhook firmado de Mercado Pago: verifica el pago y notifica
 *   GET  /api/mp/health      — health check (sin secretos)
 *
 * Env vars:
 *   MP_WEBHOOK_SECRET   — clave de Webhooks de Mercado Pago (entrada)
 *   MP_ACCESS_TOKEN     — access token de MercadoPago (obligatorio)
 *   MP_PUBLIC_KEY       — public key para el Wallet Brick del cliente (obligatorio)
 *   MP_BRIDGE_SECRET    — secreto compartido opcional: si está definido, el
 *                         cliente debe mandarlo como header `x-bridge-secret`
 *                         en /api/mp/preference (protege contra uso abusivo).
 *   CRM_WEBHOOK_URL     — URL opcional que recibe la venta confirmada (POST JSON).
 *                         Ej: el Apps Script de la landing (misma hoja de leads)
 *                         o un endpoint del CRM local vía túnel.
 *   WEBHOOK_SIGNING_SECRET — opcional: secreto whsec_... compartido con el receptor
 *                         (mismo valor que CRM_WEBHOOK_SECRET del lado CRM). Si
 *                         está definido, notifySale() firma el body según
 *                         Standard Webhooks 2026 spec (webhook-id / -timestamp /
 *                         -signature, HMAC-SHA256, replay protection). El receptor
 *                         debe verificar; si NO está definido, el envío es
 *                         best-effort sin firma (modo legacy, no recomendado).
 *                         Generar con: `npx tsx src/webhooks/secret-cli.ts generate`.
 *   ALLOWED_ORIGINS     — CSV de orígenes CORS permitidos (default: la landing).
 */

import { StandardWebhooks } from '../webhooks/standard-webhooks.js';
import { pathToFileURL } from 'url';
import { signedPaymentId } from './payment-signature.js';
import { recordRisk, riskEvents } from './finance-events.js';
import catalog from './catalog.json';
import { download, proof } from './delivery.js';
import { pesoQuote, sameQuote, settlement, type Quote } from './bcra.js';

function settlesInPesos() {
  return (catalog as { settlement?: string }).settlement === settlement;
}

async function getQuote(url: URL, cors: Record<string, string>) {
  const key = url.searchParams.get('tier') + ':' + url.searchParams.get('slug');
  const product = (catalog.products as Record<string, { price: number }>)[key];
  if (!settlesInPesos() || !product) return error('Producto no disponible', 404, cors);
  try {
    const quote = await pesoQuote(product.price);
    return json({ ok:true, catalogRevision:catalog.revision, key, quote }, 200,
      { ...cors, 'Cache-Control':'no-store' });
  } catch {
    return error('Cotización del BCRA no disponible', 503, cors);
  }
}

/** KV mínimo (evita depender de @cloudflare/workers-types). Exportado para
 *  que los tests puedan tipar el fake correctamente. */
export interface KVNamespace {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, opts?: { expirationTtl?: number }): Promise<void>;
  delete(key: string): Promise<void>;
  list(opts?: { prefix?: string; limit?: number; cursor?: string }): Promise<{
    keys: Array<{ name: string }>; list_complete?: boolean; cursor?: string;
  }>;
}

export interface Env {
  READER?: { fetch(req:Request):Promise<Response> };
  MP_WEBHOOK_SECRET?: string;
  MP_ACCESS_TOKEN?: string;
  MP_PUBLIC_KEY?: string;
  MP_BRIDGE_SECRET?: string;
  CRM_WEBHOOK_URL?: string;
  WEBHOOK_SIGNING_SECRET?: string;
  ALLOWED_ORIGINS?: string;
  /** Cola at-least-once de ventas aprobadas (polling del CRM local). */
  SALES_KV?: KVNamespace;
  /** Obligatorio para la cola, el espejo de certificados y el diagnóstico. */
  SALES_POLL_SECRET?: string;
}

const MP_API = 'https://api.mercadopago.com';

const DEFAULT_ORIGINS = [
  'https://gentlevanguard.github.io',
  'http://127.0.0.1:8080',
  'http://localhost:8080',
];

function corsHeaders(env: Env, origin: string | null): Record<string, string> {
  const allowed = (env.ALLOWED_ORIGINS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const list = allowed.length > 0 ? allowed : DEFAULT_ORIGINS;
  const ok = origin && list.includes(origin);
  return {
    'Access-Control-Allow-Origin': ok ? origin : list[0] ?? '*',
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, x-bridge-secret',
    'Access-Control-Max-Age': '86400',
    'Content-Type': 'application/json',
  };
}

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers });
}

function error(msg: string, status = 400, headers: Record<string, string> = {}): Response {
  return json({ ok: false, error: msg }, status, headers);
}

/** Valida el secreto compartido si MP_BRIDGE_SECRET está definido. */
function authorized(req: Request, env: Env): boolean {
  if (!env.MP_BRIDGE_SECRET) return true;
  const header = req.headers.get('x-bridge-secret');
  return header === env.MP_BRIDGE_SECRET;
}

/** Crea una preferencia de Checkout Pro (server-side, token nunca expuesto).
 *  workerOrigin: origen del PROPIO worker (derivado de req.url) — la
 *  notification_url debe apuntar al worker, NO a la landing (bug corregido:
 *  antes usaba backUrl=origen de la landing → MP posteaba el webhook a una
 *  página estática 404 y el CRM jamás se enteraba del pago). */
async function createPreference(
  env: Env,
  body: unknown,
  workerOrigin: string,
  cors: Record<string, string> = {},
): Promise<Response> {
  if (!env.MP_ACCESS_TOKEN) return error('MP_ACCESS_TOKEN no configurado', 500, cors);
  const b = body as {
    slug?: string;
    tier?: string;
    title?: string;
    unitPrice?: number;
    currency?: string;
    externalReference?: string;
    backUrl?: string;
    quote?: Quote;
    catalogRevision?: string;
  };
  if (!b || typeof b !== 'object') return error('Producto requerido', 400, cors);
  const product = (catalog.products as Record<string, { slug: string; tier: string; title: string; price: number; currency: string }>)[`${b.tier}:${b.slug}`];
  if (!product) return error('Producto no disponible para compra directa', 400, cors);
  const tier = product.tier;
  const title = product.title;
  const unitPrice = Number(b.unitPrice);
  if (!Number.isFinite(unitPrice) || unitPrice <= 0) {
    return error('unitPrice inválido', 400, cors);
  }
  const currency = b.currency || 'USD';
  if (unitPrice !== product.price || currency !== product.currency) {
    return error('Precio o moneda distintos del catálogo vigente. Solicita una cotización para otra moneda.', 400, cors);
  }
  // La atribución también es del servidor: una referencia del cliente no debe
  // otorgar otro material por un pago de menor importe.
  let quote: Quote | undefined;
  if (settlesInPesos()) {
    if (!env.SALES_KV) return error('Registro de cotizaciones no disponible', 503, cors);
    if (!b.quote || b.catalogRevision !== catalog.revision)
      return error('Falta confirmar la cotización', 409, cors);
    try { quote = await pesoQuote(product.price); }
    catch { return error('Cotización del BCRA no disponible', 503, cors); }
    if (!sameQuote(quote,b.quote)) return error('La cotización cambió',409,cors);
  }
  const suffix = (quote ? 'ars' : '') + crypto.randomUUID().replaceAll('-', '').slice(0, 16);
  const externalReference = `gv_${tier}_${product.slug}_${Date.now()}_${suffix}`;
  const baseUrl = quote ? 'https://gentlevanguard.github.io/academy' : (b.backUrl || '').replace(/\/+$/, '');

  const payload: Record<string, unknown> = {
    items: [
      {
        id: `${tier}:${product.slug}`,
        title,
        quantity: 1,
        unit_price: quote?.ars ?? unitPrice,
        currency_id: quote ? 'ARS' : currency,
      },
    ],
    auto_return: 'approved',
    external_reference: externalReference,
    statement_descriptor: 'GENTLE-VANGUARD ACADEMY',
    notification_url: `${workerOrigin}/api/mp/webhook?source_news=webhooks`,
  };
  if (quote) {
    const start = Date.now();
    payload.expires = true;
    payload.expiration_date_from = new Date(start).toISOString();
    payload.expiration_date_to = new Date(start + 15 * 60000).toISOString();
    // Keep the approved quote independent of subsequent changes to the rate.
    await env.SALES_KV!.put('fx:' + externalReference, JSON.stringify(quote), { expirationTtl: 90 * 86400 });
  }
  if (baseUrl) {
    payload.back_urls = {
      success: `${baseUrl}/?mp=success&ref=${encodeURIComponent(externalReference)}`,
      pending: `${baseUrl}/?mp=pending&ref=${encodeURIComponent(externalReference)}`,
      failure: `${baseUrl}/?mp=failure&ref=${encodeURIComponent(externalReference)}`,
    };
  }

  const res = await fetch(`${MP_API}/checkout/preferences`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${env.MP_ACCESS_TOKEN}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  });
  const data = (await res.json().catch(() => ({}))) as {
    id?: string;
    init_point?: string;
    sandbox_init_point?: string;
    error?: string;
    message?: string;
    cause?: unknown;
  };
  if (!res.ok) {
    // Incluye el detalle completo (código de error MP) para diagnóstico.
    return error(
      JSON.stringify({
        mpStatus: res.status,
        message: data.message ?? data.error ?? `HTTP ${res.status}`,
        cause: data.cause ?? null,
      }),
      res.status,
      cors,
    );
  }
  return json(
    {
      ok: true,
      catalogRevision: catalog.revision,
      ...(quote ? { quote } : {}),
      ...(quote && env.READER && env.SALES_POLL_SECRET ? {deliveryProof:proof(env.SALES_POLL_SECRET,externalReference)} : {}),
      preferenceId: data.id,
      initPoint: data.init_point || data.sandbox_init_point,
      externalReference: externalReference,
    },
    200,
    cors,
  );
}

/** Verifica un pago contra la API de MercadoPago (idempotente por payment id). */
async function verifyPayment(env: Env, paymentId: string): Promise<Record<string, unknown> | null> {
  if (!env.MP_ACCESS_TOKEN) return null;
  const res = await fetch(`${MP_API}/v1/payments/${paymentId}`, {
    headers: { Authorization: `Bearer ${env.MP_ACCESS_TOKEN}` },
  });
  if (!res.ok) return null;
  return (await res.json().catch(() => ({}))) as Record<string, unknown>;
}

/** Notifica la venta al CRM/hoja configurada (best-effort, nunca bloquea).
 *  Si WEBHOOK_SIGNING_SECRET está definido, firma con Standard Webhooks 2026:
 *  firma el BODY EXACTO (no re-serializar) con HMAC-SHA256, headers webhook-id/
 * timestamp/signature. El receptor (CRM) debe verificar con `StandardWebhooks.verify`.
 *  Si NO está definido, envía sin firma (legacy, no recomendado en prod).
 *
 *  SIEMPRE encola la venta en SALES_KV (cola at-least-once): aunque el push
 *  falle o no haya CRM_WEBHOOK_URL, el CRM local la recupera por polling
 *  (/api/mp/sales/pending → ack). Clave: `sale:<paymentId>:<externalRef>`.
 */
async function notifySale(env: Env, sale: Record<string, unknown>): Promise<void> {
  // 1) Encolar en KV (fuente de verdad para los pollers).
  //
  // FAN-OUT POR CONSUMIDOR
  // ----------------------
  // `/api/mp/sales/ack` hace `SALES_KV.delete(key)`: el ack es DESTRUCTIVO y
  // GLOBAL. Con una sola clave `sale:`, un segundo consumidor (hoy el Portal de
  // Cliente, apps/academy-portal) competiría con el CRM y ambos perderían
  // ventas — el que ackeara primero se llevaría la de los dos.
  //
  // Por eso cada consumidor tiene su PROPIA clave y su PROPIO ack. La clave
  // incluye el consumidor, así que borrar la de uno no afecta al otro, y cada
  // uno ve las ventas completas sin que el otro las borre.
  //
  // `crm` conserva el prefijo `sale:` para no cambiar el contrato del poller
  // que ya está en producción; los consumidores nuevos usan `consumer:<id>:`.
  if (env.SALES_KV) {
    const body = JSON.stringify({ ...sale, queuedAt: new Date().toISOString() });
    const ref = sale.externalReference ?? 'noref';
    const paymentId = sale.paymentId;
    // CRM: prefijo histórico, el poller en producción no cambia.
    const keys = [
      `sale:${paymentId}:${ref}`,
      `consumer:portal:${paymentId}:${ref}`,
    ];
    let failed = false;
    for (const key of keys) {
      try {
        await env.SALES_KV.put(key, body);
      } catch (err) {
        failed = true;
        console.error('[mp-bridge] No se pudo encolar una venta', err instanceof Error ? err.name : 'KV');
      }
    }
    // Reintentar el webhook es seguro. Confirmarlo sin ambas copias perdería una venta.
    if (failed) throw new Error('Entrega pendiente de reintento');
  }
  // 2) Push best-effort al CRM (si hay URL configurada).
  if (!env.CRM_WEBHOOK_URL) return;
  const payload = { event: 'mp_sale', ts: new Date().toISOString(), ...sale };
  const body = JSON.stringify(payload);
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (env.WEBHOOK_SIGNING_SECRET) {
    try {
      const sw = new StandardWebhooks(env.WEBHOOK_SIGNING_SECRET);
      const id = `mp_sale_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      const ts = Math.floor(Date.now() / 1000);
      headers['webhook-id'] = id;
      headers['webhook-timestamp'] = ts.toString();
      headers['webhook-signature'] = sw.sign(id, ts, body);
    } catch (err) {
      // Firma malformada → no enviar antes que enviar sin firma; abort best-effort.
      console.error(`[mp-bridge] firma webhook inválida: ${err instanceof Error ? err.message : err}`);
      return;
    }
  }
  try {
    await fetch(env.CRM_WEBHOOK_URL, { method: 'POST', headers, body });
  } catch {
    /* best-effort */
  }
}

/** Mismo contrato que los eventos financieros. Sin secreto no se habilita la operación. */
function pollRejection(req: Request, env: Env): Response | null {
  if (!env.SALES_POLL_SECRET?.trim()) return error('servicio no configurado', 503);
  if (req.headers.get('x-poll-secret') !== env.SALES_POLL_SECRET) return error('no autorizado', 401);
  return null;
}

/**
 * Prefijo de los certificados reflejados en KV por el Portal de Cliente.
 *
 * Separate de la cola de ventas (`sale:` / `consumer:portal:`) a proposito:
 * los certificados no se consumen, se consultan, y mezclarlos haria que un
 * barrido de la cola los borrara.
 */
const CERT_PREFIX = 'cert:';

/**
 * Espejo de certificados — lo escribe el Portal de Cliente.
 *
 * El Portal corre en loopback (ADR-0017) asi que su SQLite no es alcanzable
 * desde internet: un tercero no podria verificar un certificado emitido en una
 * maquina. Al emitir, el Portal refleja aqui una COPIA minima (lo minimo
 * para verificar) y este endpoint lo sirve sin sesion.
 *
 * Lo que NO se copia: email, id del estudiante, score. El nombre va enmascarado
 * aca tambien — un store publico con el nombre completo de una persona es un
 * problema de privacidad, no un atajo.
 */
interface MirroredCertificate {
  code: string;
  courseTitle: string;
  /** Ya enmascarado ("Ana M. L."). */
  studentName: string;
  issuedAt: string;
  /** 1 = revocado. Un certificado revocado se marca, no se borra: borrar lo
   *  haria que un codigo revocado volviera "no existe" en vez de "revocado". */
  revoked: boolean;
}

async function handleCertMirror(req: Request, env: Env): Promise<Response> {
  const denied = pollRejection(req, env);
  if (denied) return denied;
  if (!env.SALES_KV) return error('SALES_KV no configurado', 503);

  let body: Partial<MirroredCertificate>;
  try {
    body = (await req.json()) as Partial<MirroredCertificate>;
  } catch {
    return error('JSON invalido', 400);
  }

  const code = typeof body.code === 'string' ? body.code.replace(/[^0-9A-Z]/gi, '').toUpperCase() : '';
  if (code.length !== 24) return error('code requerido (24 caracteres normalizados)', 400);
  if (typeof body.courseTitle !== 'string' || !body.courseTitle.trim()) {
    return error('courseTitle requerido', 400);
  }
  if (typeof body.studentName !== 'string' || !body.studentName.trim()) {
    return error('studentName requerido', 400);
  }

  const record: MirroredCertificate = {
    code,
    courseTitle: body.courseTitle.trim().slice(0, 200),
    studentName: body.studentName.trim().slice(0, 120),
    issuedAt: typeof body.issuedAt === 'string' ? body.issuedAt : new Date().toISOString(),
    revoked: body.revoked === true,
  };

  try {
    // TTL de 2 años: pasado eso el certificado deja de poder verificarse, que
    // es preferible a servir un registro eterno de datos personales.
    await env.SALES_KV.put(`${CERT_PREFIX}${code}`, JSON.stringify(record), {
      expirationTtl: 60 * 60 * 24 * 730,
    });
  } catch (err) {
    return error(`KV put fallo: ${err instanceof Error ? err.message : 'error'}`, 500);
  }
  return json({ ok: true, code: record.code, revoked: record.revoked });
}

/**
 * Verificacion PUBLICA de un certificado, sin sesion.
 *
 * Devuelve lo MINIMO: curso, nombre YA enmascarado, fecha, validez. Sin
 * email, sin score, sin id: un endpoint publico es un oraculo y cuanto menos
 * devuelve, menos se puede enumerar.
 */
async function handleCertVerify(req: Request, env: Env, rawCode: string): Promise<Response> {
  if (!env.SALES_KV) return error('SALES_KV no configurado', 503);
  const code = String(rawCode ?? '')
    .toUpperCase()
    .replace(/[^0-9A-Z]/g, '')
    // Corrige los confundibles que la gente escribe al transcribir a mano.
    .split('')
    .map((ch) => ({ I: '1', L: '1', O: '0', U: 'V' })[ch] ?? ch)
    .join('');
  if (code.length !== 24) return json({ valid: false, error: 'codigo invalido' }, 400);

  const raw = await env.SALES_KV.get(`${CERT_PREFIX}${code}`);
  if (!raw) return json({ valid: false, error: 'no existe un certificado con ese codigo' }, 404);

  let rec: MirroredCertificate;
  try {
    rec = JSON.parse(raw) as MirroredCertificate;
  } catch {
    return json({ valid: false, error: 'registro corrupto' }, 500);
  }

  // La lectura pública nunca reescribe el certificado ni su vencimiento.
  // KV no ofrece incremento atómico. Este indicador aproximado no decide validez.
  try {
    const counter = `cert-views:${code}`;
    const seen = Number(await env.SALES_KV.get(counter));
    const next = Number.isSafeInteger(seen) && seen >= 0 ? Math.min(seen + 1, Number.MAX_SAFE_INTEGER) : 1;
    await env.SALES_KV.put(counter, String(next), { expirationTtl: 86400 });
  } catch {
    // El contador es auxiliar. Una caída de la métrica no invalida el certificado.
  }

  if (rec.revoked) {
    return json({ valid: false, revoked: true, code, error: 'el certificado fue revocado' });
  }
  return json({
    valid: true,
    code,
    courseTitle: rec.courseTitle,
    studentName: rec.studentName,
    issuedAt: rec.issuedAt,
  });
}

/** Prefijos de cola por consumidor. `crm` mantiene su prefijo histórico. */
const QUEUE_PREFIXES = { crm: 'sale:', portal: 'consumer:portal:' } as const;
type QueueConsumer = keyof typeof QUEUE_PREFIXES;

function resolveConsumer(value: string | null): QueueConsumer {
  return value === 'portal' ? 'portal' : 'crm';
}

/**
 * Una clave pertenece al consumidor cuyo prefijo tiene. Nada más: el resto
 * de la clave es `<paymentId>:<externalReference>` y contiene `:`-legítimamente.
 */
function isOwnKey(key: string, prefix: string): boolean {
  return key.startsWith(prefix) && key.length > prefix.length;
}

/** Un consumidor no puede tocar las claves de otro (ni las prefijas de sistema). */
function isForeignKey(key: string, prefix: string): boolean {
  if (key.startsWith(prefix)) return false;
  return key.startsWith('sale:') || key.startsWith('consumer:');
}

/**
 * GET /api/mp/sales/pending — ventas encoladas de un consumidor.
 *
 * `?consumer=crm` (default) o `?consumer=portal`. Cada uno ve su cola
 * completa; ackear una no afecta la del otro.
 */
async function handleSalesPending(req: Request, env: Env): Promise<Response> {
  const denied = pollRejection(req, env);
  if (denied) return denied;
  if (!env.SALES_KV) return error('SALES_KV no configurado', 500);
  const url = new URL(req.url);
  const limit = Math.max(1, Math.min(Math.floor(Number(url.searchParams.get('limit')) || 50), 200));
  const cursor = url.searchParams.get('cursor') || undefined;
  const consumer = resolveConsumer(url.searchParams.get('consumer'));
  const prefix = QUEUE_PREFIXES[consumer];

  const kv = env.SALES_KV;
  const listed = await kv.list({ prefix, limit, cursor });
  const keys = listed.keys.slice(0, limit).filter((k) => isOwnKey(k.name, prefix));
  const sales: Array<Record<string, unknown>> = [];
  for (let i = 0; i < keys.length; i += 6) {
    const batch = keys.slice(i, i + 6);
    const rows = await Promise.all(batch.map((key) => kv.get(key.name)));
    for (const [index, raw] of rows.entries()) {
      if (!raw) continue;
      try {
        sales.push({ ...JSON.parse(raw), _key: batch[index].name, _consumer: consumer });
      } catch {
        console.warn('[mp-bridge] Registro de venta ilegible');
      }
    }
  }
  const nextCursor = listed.list_complete === false ? listed.cursor : undefined;
  return json({ ok: true, consumer, prefix, count: sales.length, sales, nextCursor });
}

/**
 * POST /api/mp/sales/ack — el consumidor confirma procesamiento → se borra DE SU
 * cola. Las claves de otros consumidores se rechazan con 400 en vez de
 * borrarse: sin eso, un bug en un cliente podría vaciarle la cola al otro.
 */
async function handleSalesAck(req: Request, env: Env): Promise<Response> {
  const denied = pollRejection(req, env);
  if (denied) return denied;
  if (!env.SALES_KV) return error('SALES_KV no configurado', 500);
  const body = (await req.json().catch(() => ({}))) as { keys?: string[]; consumer?: string };
  const consumer = resolveConsumer(body.consumer ?? new URL(req.url).searchParams.get('consumer'));
  const prefix = QUEUE_PREFIXES[consumer];

  const requested = Array.isArray(body.keys) ? body.keys.filter((k): k is string => typeof k === 'string' && k.length > 0) : [];
  if (requested.length === 0) return error('keys requerido (array de claves de tu cola)', 400);

  // Estricto: TODA clave debe pertenecer a la cola del consumidor. Se
  // distingue el caso de otro consumidor (aislamiento) del resto (basura).
  const foreign = requested.filter((k) => isForeignKey(k, prefix));
  if (foreign.length > 0) {
    return error(
      `rechazadas ${foreign.length} clave(s) de otro consumidor: ${foreign.slice(0, 3).join(', ')}`,
      400,
    );
  }
  const invalid = requested.filter((k) => !isOwnKey(k, prefix));
  if (invalid.length > 0) {
    return error(
      `${invalid.length} clave(s) no pertenecen a la cola '${prefix}' de '${consumer}': ${invalid.slice(0, 3).join(', ')}`,
      400,
    );
  }

  let acked = 0;
  for (const key of requested) {
    try { await env.SALES_KV.delete(key); acked++; } catch { /* best-effort */ }
  }
  return json({ ok: true, acked, consumer, prefix });
}

/** Webhook firmado de Mercado Pago: verifica el pago y registra la venta. */
async function handleWebhook(req: Request, env: Env): Promise<Response> {
  if (!env.MP_WEBHOOK_SECRET?.trim()) return error('Webhook sin configurar', 503);
  const paymentId = signedPaymentId(req, env.MP_WEBHOOK_SECRET);
  if (!paymentId) return error('Firma inválida', 401);

  const body = (await req.json().catch(() => null)) as {
    type?: unknown;
    data?: { id?: unknown };
  } | null;
  const id = body?.data?.id;
  if (
    body?.type !== 'payment' ||
    !(typeof id === 'string' || (typeof id === 'number' && Number.isSafeInteger(id))) ||
    String(id) !== paymentId
  ) return error('Notificación de pago inválida', 400);

  const payment = await verifyPayment(env, paymentId);
  if (!payment || String(payment.id) !== paymentId) return error('No se pudo verificar el pago', 502);

  const status = String(payment.status || '');
  const review = await recordRisk(env, paymentId, payment);
  if (review) return review;
  const sale = {
    paymentId,
    status,
    statusDetail: payment.status_detail || null,
    amount: payment.transaction_amount ?? null,
    currency: payment.currency_id || null,
    externalReference: payment.external_reference || null,
    payerEmail: (payment.payer as { email?: string } | undefined)?.email || null,
    paymentMethod: (payment.payment_method_id as string | undefined) || null,
    dateApproved: payment.date_approved || null,
  };

  if (status === 'refunded') {
    // Solo el pago consultado al proveedor confirma la devolución. No reutilizar la
    // clave de aprobación: una escritura tardía en KV podría revertir la baja.
    const amount = payment.transaction_amount;
    if (
      typeof amount !== 'number' ||
      !Number.isFinite(amount) ||
      amount <= 0 ||
      payment.transaction_amount_refunded !== amount
    ) {
      return error('Importe de devolución total sin confirmar', 503);
    }
    if (!env.SALES_KV) return error('Cola del Portal no disponible', 503);
    await env.SALES_KV.put(
      'consumer:portal:!refund:' + paymentId,
      JSON.stringify({ ...sale, queuedAt: new Date().toISOString() }),
    );
    return json({ ok: true, status, paymentId });
  }
  if (status === 'approved') {
    const reference = String(sale.externalReference ?? '');
    if (/^gv_[a-z-]+_[a-z0-9-]+_\d+_ars[a-f0-9]{16}$/.test(reference)) {
      const stored = await env.SALES_KV?.get('fx:' + reference);
      // KV can lag behind the notification. Let Mercado Pago retry.
      if (!stored) return error('Cotización pendiente de sincronización', 503);
      const quote: Quote = JSON.parse(stored);
      if (sale.currency === 'ARS' && sale.amount === quote.ars) {
        await notifySale(env, { ...sale, verifiedQuote: quote });
        if(env.READER && /^\d+$/.test(paymentId)) await env.SALES_KV!.put('paid:'+reference,paymentId,{expirationTtl:7*86400});
        return json({ ok:true, status, paymentId });
      }
      await notifySale(env, { ...sale, needsReview: true });
      return json({ ok:true, status, paymentId, needsReview:true });
    }
    await notifySale(env, sale);
  }
  // Responder 200 siempre (MercadoPago reintenta si no responde 2xx).
  return json({ ok: true, status, paymentId });
}

async function handlePreference(req: Request, env: Env): Promise<Response> {
  // La respuesta de este endpoint la lee el NAVEGADOR de la landing: sin
  // cabeceras CORS el navegador bloquea la respuesta y el checkout nunca
  // llega a MercadoPago (el POST sí creaba la preferencia en el servidor,
  // pero el cliente recibía un error de red). PowerShell/curl no aplican
  // CORS, por eso el endpoint "funcionaba" en los tests de consola.
  const cors = corsHeaders(env, req.headers.get('origin'));
  if (!authorized(req, env)) return error('no autorizado', 401, cors);
  const body = await req.json().catch(() => ({}));
  return createPreference(env, body, new URL(req.url).origin, cors);
}

/** Diagnóstico del token MP (sin exponerlo): valida contra /users/me en
 *  AMBOS hosts (api.mercadolibre.com = cuenta/usuario; api.mercadopago.com =
 *  pagos) y reporta el estado. Útil para depurar 403/401 de la API. */
async function handleDiag(req: Request, env: Env): Promise<Response> {
  const headers = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' };
  const denied = pollRejection(req, env);
  if (denied) return json({ ok: false }, denied.status, headers);
  if (!env.MP_ACCESS_TOKEN?.trim()) return json({ ok: false }, 503, headers);
  const hosts = ['https://api.mercadolibre.com', 'https://api.mercadopago.com'];
  const results: Array<{ httpStatus: number | null; ok: boolean }> = [];
  for (const host of hosts) {
    try {
      const res = await fetch(`${host}/users/me`, {
        headers: { Authorization: `Bearer ${env.MP_ACCESS_TOKEN}` },
        redirect: 'error',
        signal: AbortSignal.timeout(5000),
      });
      await res.body?.cancel();
      results.push({ httpStatus: res.status, ok: res.ok });
    } catch {
      results.push({ httpStatus: null, ok: false });
    }
  }
  return json({ ok: results.some((r) => r.ok), results }, 200, headers);
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    const origin = req.headers.get('origin');
    const cors = corsHeaders(env, origin);

    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });

    try {
      if (req.method==='POST' && url.pathname==='/api/mp/download') return await download(req,env,cors,verifyPayment);
      if (url.pathname === '/api/mp/health') {
        return json(
          { ok: true, hasToken: Boolean(env.MP_ACCESS_TOKEN), hasPublicKey: Boolean(env.MP_PUBLIC_KEY), catalogRevision: catalog.revision, reader: Boolean(env.READER && env.SALES_POLL_SECRET), settlement: settlesInPesos() ? settlement : 'USD', products: Object.keys(catalog.products).length },
          200,
          cors,
        );
      }
      if (req.method === 'GET' && url.pathname === '/api/mp/quote') return getQuote(url, cors);
      if (url.pathname === '/api/mp/diag' && req.method === 'GET') {
        return handleDiag(req, env);
      }
      if (url.pathname === '/api/mp/preference' && req.method === 'POST') {
        return handlePreference(req, env);
      }
      if (url.pathname === '/api/mp/webhook' && req.method === 'POST') {
        return await handleWebhook(req, env);
      }
      if (url.pathname === '/api/mp/finance/events' && req.method === 'GET') {
        return await riskEvents(req, env);
      }
      if (url.pathname === '/api/mp/sales/pending' && req.method === 'GET') {
        return await handleSalesPending(req, env);
      }
      if (url.pathname === '/api/mp/sales/ack' && req.method === 'POST') {
        return handleSalesAck(req, env);
      }
      // Certificados (espejo del Portal de Cliente). La verificacion es
      // PUBLICA y sin sesion: es lo que hace que el certificado valga para un
      // tercero. El espejo SI exige el secreto de la cola.
      if (url.pathname === '/api/mp/cert/mirror' && req.method === 'POST') {
        return handleCertMirror(req, env);
      }
      // Importante: `mirror` esta reservado para el POST. Si cae aca con GET,
      // responderiamos "codigo invalido" para un codigo de 6 letras que NO es
      // un certificado. Mejor 404 explicito: la URL no existe para GET.
      if (url.pathname.startsWith('/api/mp/cert/') && url.pathname !== '/api/mp/cert/mirror' && req.method === 'GET') {
        return handleCertVerify(req, env, decodeURIComponent(url.pathname.slice('/api/mp/cert/'.length)));
      }
      return error('not found', 404, cors);
    } catch (err) {
      return error(err instanceof Error ? err.message : String(err), 500, cors);
    }
  },
};

// ─── Modo local (dev/tests) ────────────────────────────────────────────────
// `node --import tsx src/mp-bridge/worker.ts` levanta un servidor HTTP local
// con el mismo contrato, para probar sin desplegar.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { createServer } = await import('node:http');
  const env: Env = {
    MP_WEBHOOK_SECRET: process.env.MP_WEBHOOK_SECRET,
    MP_ACCESS_TOKEN: process.env.MP_ACCESS_TOKEN,
    MP_PUBLIC_KEY: process.env.MP_PUBLIC_KEY,
    MP_BRIDGE_SECRET: process.env.MP_BRIDGE_SECRET,
    CRM_WEBHOOK_URL: process.env.CRM_WEBHOOK_URL,
    WEBHOOK_SIGNING_SECRET: process.env.WEBHOOK_SIGNING_SECRET,
    ALLOWED_ORIGINS: process.env.ALLOWED_ORIGINS,
    SALES_POLL_SECRET: process.env.SALES_POLL_SECRET,
  };
  const handler = (await import('./worker.js')).default;
  const server = createServer(async (req, res) => {
    const body = await new Promise<string>((resolve) => {
      let data = '';
      req.on('data', (c) => (data += c));
      req.on('end', () => resolve(data));
    });
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) {
      if (typeof v === 'string') headers.set(k, v);
    }
    const request = new Request(url.toString(), {
      method: req.method,
      headers,
      body: ['GET', 'HEAD'].includes(req.method || '') ? undefined : body,
    });
    const response = await handler.fetch(request, env);
    const headersOut: Record<string, string> = {};
    response.headers.forEach((value, key) => {
      headersOut[key] = value;
    });
    res.writeHead(response.status, headersOut);
    res.end(await response.text());
  });
  const port = Number(process.env.PORT || 8787);
  server.listen(port, () => {
    console.log(`[mp-bridge] local server on http://127.0.0.1:${port}`);
    console.log(`[mp-bridge] health: http://127.0.0.1:${port}/api/mp/health`);
  });
}
