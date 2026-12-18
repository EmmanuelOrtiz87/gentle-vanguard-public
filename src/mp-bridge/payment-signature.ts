import { createHmac, timingSafeEqual } from 'node:crypto';

// Checkout Pro payment events only. The body and legacy IPN id are NOT signed.
// https://www.mercadopago.com.ar/developers/es/docs/your-integrations/notifications/webhooks
export function signedPaymentId(req: Request, secret: string, now = Date.now()): string | null {
  const params = new URL(req.url).searchParams;
  const ids = params.getAll('data.id');
  const requestId = req.headers.get('x-request-id');
  const signature = req.headers.get('x-signature');
  if (
    ids.length !== 1 ||
    !/^[1-9]\d{0,23}$/.test(ids[0]) ||
    params.has('id') ||
    !requestId ||
    !/^[A-Za-z0-9._-]{1,200}$/.test(requestId) ||
    !signature ||
    signature.length > 1024
  )
    return null;

  const fields = new Map<string, string>();
  for (const pair of signature.split(',')) {
    const match = /^(ts|v\d+)=([a-fA-F0-9]+)$/.exec(pair.trim());
    if (!match || fields.has(match[1])) return null;
    fields.set(match[1], match[2]);
  }
  const ts = fields.get('ts');
  const v1 = fields.get('v1');
  if (!ts || ![10, 13].includes(ts.length) || !/^\d+$/.test(ts) || !v1 || v1.length !== 64)
    return null;

  // Keep the exact timestamp in the manifest. Normalize only for clock drift.
  const issued = Number(ts) * (ts.length === 10 ? 1000 : 1);
  if (Math.abs(now - issued) > 300_000) return null;
  const manifest = 'id:' + ids[0] + ';request-id:' + requestId + ';ts:' + ts + ';';
  const expected = createHmac('sha256', secret).update(manifest).digest();
  return timingSafeEqual(expected, Buffer.from(v1, 'hex')) ? ids[0] : null;
}
