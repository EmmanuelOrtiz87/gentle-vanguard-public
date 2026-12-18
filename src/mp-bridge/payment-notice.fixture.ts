import { createHmac, randomBytes, randomUUID } from 'node:crypto';

export const testSecret = randomBytes(32).toString('hex');

// Independent fixture for the provider's payment protocol, never a real credential.
export function paymentNotice(id: number, ts = Math.floor(Date.now() / 1000), secret = testSecret) {
  const requestId = randomUUID();
  const manifest = ['id:' + id, 'request-id:' + requestId, 'ts:' + ts, ''].join(';');
  const digest = createHmac('sha256', secret).update(manifest).digest('hex');
  return new Request('https://gv-mp-bridge.test/api/mp/webhook?type=payment&data.id=' + id, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-request-id': requestId,
      'x-signature': 'ts=' + ts + ',v1=' + digest,
    },
    body: JSON.stringify({ type: 'payment', data: { id: String(id) } }),
  });
}
