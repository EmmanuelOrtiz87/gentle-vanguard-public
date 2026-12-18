export function permittedLocalTarget(provider: string, value: string, explicit = false): boolean {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  if (
    url.protocol !== 'http:' ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.hostname !== '127.0.0.1'
  )
    return false;
  if (explicit) return true;
  return (
    (url.pathname === '/v1' || url.pathname === '/v1/') &&
    ((provider === 'ollama' && url.port === '11434') ||
      (provider === 'lm-studio' && url.port === '1234'))
  );
}

/** Ollama can proxy a cloud model through loopback. Verify its metadata first. */
export async function requireLocalOllama(model: string, request: typeof fetch = fetch) {
  const res = await request('http://127.0.0.1:11434/api/show', {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(10000),
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model }),
  });
  if (!res.ok) throw Error('Modelo local ausente: ' + model);
  const info = (await res.json()) as {
    remote_model?: string;
    remote_host?: string;
    details?: { parameter_size?: string };
  };
  if (info.remote_model || info.remote_host || !info.details?.parameter_size)
    throw Error('No se pudo confirmar el modelo local');
}
