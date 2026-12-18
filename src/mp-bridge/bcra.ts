/** BCRA, tipo de cambio minorista promedio vendedor, pesos por dólar. */
export const rateUrl = 'https://api.bcra.gob.ar/estadisticas/v4.0/Monetarias/4?limit=1';
export const settlement = 'ARS-BCRA-4-v1';

export type Quote = {
  usd: number;
  ars: number;
  rate: number;
  date: string;
};

export function quoteFrom(data: unknown, usd: number, now = Date.now()): Quote {
  const response = data as {
    status?: number;
    results?: { idVariable: number; detalle: { fecha: string; valor: number }[] }[];
  };
  const series = response?.results?.[0];
  const row = series?.detalle?.[0];
  if (
    response?.status !== 200 ||
    series?.idVariable !== 4 ||
    !row ||
    !/^\d{4}-\d{2}-\d{2}$/.test(row.fecha) ||
    !Number.isFinite(row.valor) ||
    row.valor <= 0
  )
    throw Error('Respuesta inválida del BCRA');
  const midnight = Date.parse(row.fecha + 'T00:00:00-03:00');
  const age = Math.floor((now - midnight) / 86400000);
  // Allow weekends and long holidays, never a future or stale observation.
  if (
    !Number.isFinite(age) ||
    age < 0 ||
    age > 5 ||
    new Date(midnight).toISOString().slice(0, 10) !== row.fecha
  )
    throw Error('Cotización del BCRA fuera de vigencia');
  const usdCents = Math.round(usd * 100);
  const rateCents = Math.round(row.valor * 100);
  const scaled = usdCents * rateCents;
  if (
    !Number.isSafeInteger(scaled + 50) ||
    scaled <= 0 ||
    rateCents / 100 !== row.valor ||
    usdCents / 100 !== usd ||
    usd <= 0
  )
    throw Error('Importe inválido');
  return { usd, ars: Math.floor((scaled + 50) / 100) / 100, rate: row.valor, date: row.fecha };
}

export async function pesoQuote(usd: number): Promise<Quote> {
  const options = {
    signal: AbortSignal.timeout(5500),
    redirect: 'manual' as const,
    cf: { cacheEverything: true, cacheTtlByStatus: { '200': 180, '400-599': 0 } },
  };
  const response = await fetch(rateUrl, options);
  if (!response.ok) throw Error('BCRA HTTP ' + response.status);
  return quoteFrom(await response.json(), usd);
}

export function sameQuote(expected: Quote, actual?: Partial<Quote>): boolean {
  return (
    expected.usd === actual?.usd &&
    expected.date === actual.date &&
    expected.rate === actual.rate &&
    expected.ars === actual.ars
  );
}
