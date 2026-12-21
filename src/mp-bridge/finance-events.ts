import type { Env } from './worker.js';

function reply(body: unknown, status = 200) {
  return Response.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } });
}

// Solo después de verificar la firma y consultar el pago al proveedor.
export async function recordRisk(env: Env, paymentId: string, payment: Record<string, unknown>) {
  const { status, transaction_amount: amount, transaction_amount_refunded: refunded } = payment;
  let kind: string;
  if (status === 'in_mediation' || status === 'charged_back') kind = status;
  else if (status === 'approved' && refunded !== undefined && refunded !== null && refunded !== 0) {
    kind =
      typeof refunded === 'number' &&
      typeof amount === 'number' &&
      refunded > 0 &&
      refunded < amount
        ? 'partial_refund'
        : 'inconsistent_refund';
  } else return;
  if (!env.SALES_KV) return reply({ ok: false }, 503);
  const at =
    typeof payment.date_last_updated === 'string' ? Date.parse(payment.date_last_updated) : NaN;
  const event = {
    paymentId,
    kind,
    amount: typeof amount === 'number' ? amount : null,
    refunded: typeof refunded === 'number' ? refunded : null,
    currency:
      typeof payment.currency_id === 'string' && /^[A-Z]{3}$/.test(payment.currency_id)
        ? payment.currency_id
        : null,
    providerAt: Number.isFinite(at) ? new Date(at).toISOString() : null,
    observedAt: new Date().toISOString(),
  };
  // Cada estado del proveedor tiene una clave estable. Releerlo actualiza la última observación.
  const key = ['finance', paymentId, kind, event.providerAt ?? '-', event.refunded ?? '-'].join(
    ':',
  );
  await env.SALES_KV.put(key, JSON.stringify(event));
  if (kind !== 'partial_refund') return reply({ ok: true, paymentId, needsReview: true });
}

export async function riskEvents(req: Request, env: Env) {
  if (!env.SALES_KV || !env.SALES_POLL_SECRET?.trim()) return reply({ ok: false }, 503);
  if (req.headers.get('x-poll-secret') !== env.SALES_POLL_SECRET) return reply({ ok: false }, 401);
  const params = new URL(req.url).searchParams;
  const id = params.get('paymentId') ?? '';
  if (!/^[1-9]\d{0,23}$/.test(id)) return reply({ ok: false }, 400);
  const prefix = 'finance:' + id + ':';
  const kv = env.SALES_KV;
  const page = await kv.list({ prefix, limit: 40, cursor: params.get('cursor') || undefined });
  const events: unknown[] = [];
  for (const { name } of page.keys) {
    if (!name.startsWith(prefix)) return reply({ ok: false }, 503);
    const raw = await kv.get(name);
    if (!raw) return reply({ ok: false }, 503);
    events.push(JSON.parse(raw));
  }
  return reply({
    ok: true,
    events,
    nextCursor: page.list_complete === false ? page.cursor : undefined,
  });
}
