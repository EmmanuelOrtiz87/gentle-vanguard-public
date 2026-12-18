// Shared with Academy parity checks. Wrangler's deployment history need not include a URL.
export const academyBridgeOrigin = 'https://gv-mp-bridge.gentlevanguard.workers.dev';

export async function checkAcademyBridge(
  request = fetch,
): Promise<{ ok: boolean; message: string }> {
  const url = academyBridgeOrigin + '/api/mp/health';
  let response: Response;
  try {
    response = await request(url, { signal: AbortSignal.timeout(10_000), redirect: 'manual' });
  } catch (error) {
    const reason = error instanceof Error ? error.name : 'Error de red';
    return { ok: false, message: `${url} sin respuesta (${reason})` };
  }
  const status = `${url} → HTTP ${response.status}`;
  if (response.status !== 200) return { ok: false, message: status };

  const health = await response.json().catch(() => null);
  if (health?.ok !== true || !Number.isSafeInteger(health.products) || health.products < 1) {
    return { ok: false, message: status + ' · respuesta de salud inválida o catálogo vacío' };
  }
  const missing = (['hasToken', 'hasPublicKey', 'reader'] as const).filter(
    (field) => health[field] !== true,
  );
  if (missing.length) {
    return { ok: false, message: status + ' · revisar ' + missing.join(', ') };
  }
  return { ok: true, message: status + ' (OK) · ' + health.products + ' productos' };
}
