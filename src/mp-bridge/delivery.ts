import { createHmac, timingSafeEqual } from 'node:crypto';
import type { Env } from './worker.js';
import catalog from './catalog.json';
import type { Quote } from './bcra.js';

export function proof(secret: string, ref: string) {
  return createHmac('sha256', secret)
    .update('academy-download/v1/' + ref)
    .digest('hex');
}

export async function download(
  req: Request,
  env: Env,
  cors: Record<string, string>,
  verify: (env: Env, id: string) => Promise<Record<string, unknown> | null>,
) {
  const headers = {
    ...cors,
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
  };
  const reject = (status: number) => new Response('{}', { status, headers });
  if (!env.READER || !env.SALES_KV || !env.SALES_POLL_SECRET) return reject(503);
  const body = (await req.json().catch(() => null)) as {
    ref?: unknown;
    proof?: unknown;
    payment?: unknown;
  } | null;
  if (
    !body ||
    typeof body.ref !== 'string' ||
    typeof body.proof !== 'string' ||
    !/^[0-9a-f]{64}$/.test(body.proof)
  )
    return reject(403);
  const ref = body.ref;
  const parts = /^gv_([a-z-]+)_([a-z0-9-]+)_(\d{13})_ars[a-f0-9]{16}$/.exec(ref);
  if (
    !parts ||
    !timingSafeEqual(Buffer.from(body.proof), Buffer.from(proof(env.SALES_POLL_SECRET, ref)))
  )
    return reject(403);
  const age = Date.now() - Number(parts[3]);
  if (age < 0 || age > 7 * 86400000) return reject(410);
  const item = catalog.products[(parts[1] + ':' + parts[2]) as keyof typeof catalog.products];
  if (!item) return reject(403);
  const payment =
    typeof body.payment === 'string' && /^\d{1,22}$/.test(body.payment)
      ? body.payment
      : await env.SALES_KV.get('paid:' + ref);
  if (!payment || !/^\d{1,22}$/.test(payment)) return reject(409);
  const raw = await env.SALES_KV.get('fx:' + ref);
  if (!raw) return reject(409);
  const quote = JSON.parse(raw) as Quote;
  const p = await verify(env, payment);
  if (
    !p ||
    String(p.id) !== payment ||
    p.external_reference !== ref ||
    p.status !== 'approved' ||
    p.currency_id !== 'ARS' ||
    p.transaction_amount !== quote.ars ||
    quote.usd !== item.price ||
    !(quote.ars > 0) ||
    Number(p.transaction_amount_refunded || 0) !== 0
  )
    return reject(409);
  const name = item.tier + '-' + item.slug;
  const file = await env.READER.fetch(new Request('https://reader.invalid/' + name + '.bin'));
  if (file.status !== 200 || !file.body) return reject(503);
  return new Response(file.body, {
    headers: {
      ...headers,
      'Content-Type': 'application/octet-stream',
      'Content-Disposition': 'attachment; filename="' + name + '.html"',
      'Access-Control-Expose-Headers': 'Content-Disposition',
    },
  });
}
