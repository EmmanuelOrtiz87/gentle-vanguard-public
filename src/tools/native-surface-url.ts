/** The public site's lifecycle belongs to academy-landing, including its root. */
export function surfaceUrl(
  surface: string,
  registry: ReadonlyArray<{ dir: string; url: string }>,
): string {
  const owner = surface === 'corporate-web' ? 'academy-landing' : surface;
  const app = registry.find((a) => a.dir === 'apps/' + owner);
  if (!app) throw new Error('Superficie sin URL registrada: ' + surface);
  const url = new URL(app.url);
  if (!url.port || url.port === '0') throw new Error('Puerto inválido para ' + surface);
  const origin = 'http://127.0.0.1:' + url.port;
  if (surface === 'corporate-web') return origin + '/';
  if (surface === 'academy-landing') return origin + '/academy/';
  return origin + url.pathname + url.search + url.hash;
}

export function checkPublicPage(
  app: string,
  expected: string,
  actual: string,
  title: string,
  marker: string | undefined,
) {
  const academy = app === 'academy-landing';
  const identity = academy ? 'academy' : 'corporate';
  const matches = academy ? /^GentleVanguard Academy\b/ : /^GentleVanguard\b(?! Academy\b)/;
  if (actual !== expected || marker !== identity || !matches.test(title)) {
    throw new Error(
      `Se esperaba ${identity} en ${expected}. Se recibió ${marker} en ${actual} (${title})`,
    );
  }
}
