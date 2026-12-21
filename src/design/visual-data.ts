import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import type { BrowserContext } from 'playwright';

// Only for local, unauthenticated visual comparisons. Never persist headers or cookies.
export async function freezeVisualData(
  ctx: BrowserContext,
  app: string,
  origin: string,
  directory: string,
  record: boolean,
) {
  const paths =
    app === 'command-center'
      ? ['/api/apps']
      : app === 'web-dashboard'
        ? [
            '/api/history/sessions',
            '/api/traces',
            '/api/health',
            '/api/process-hygiene',
            '/api/continuations',
            '/api/mesh',
          ]
        : [];
  if (!paths.length) return;
  const url = new URL(origin);
  if (!['127.0.0.1', 'localhost'].includes(url.hostname))
    throw Error('Solo se admiten datos locales');
  const timeFile = join(directory, app + '-clock.json');
  const now = record ? Date.now() : Number(readFileSync(timeFile, 'utf8'));
  if (record) writeFileSync(timeFile, String(now), { flag: 'wx', mode: 0o600 });
  if (app === 'command-center') {
    // Use the existing polling fallback. SSE would replace the initial inventory mid-capture.
    await ctx.addInitScript(() => {
      Reflect.deleteProperty(window, 'EventSource');
    });
  }
  const pending = new Map<string, Promise<string>>();
  await ctx.route(
    (u) => u.origin === url.origin && paths.includes(u.pathname),
    async (route) => {
      const request = route.request();
      if (request.method() !== 'GET' || new URL(request.frame().url()).origin !== url.origin)
        return route.fallback();
      const endpoint = new URL(request.url());
      const key =
        endpoint.pathname +
        '-' +
        createHash('sha256').update(endpoint.search).digest('hex').slice(0, 16);
      const file = join(directory, app + key.replaceAll('/', '-') + '.json');
      let body = pending.get(key);
      if (!body) {
        body = (async () => {
          if (!record) return readFileSync(file, 'utf8');
          const res = await route.fetch({ maxRedirects: 0, timeout: 30000 });
          if (!res.ok() || !res.headers()['content-type']?.includes('application/json'))
            throw Error('Respuesta inesperada en ' + key);
          const json = JSON.stringify(await res.json());
          writeFileSync(file, json, { flag: 'wx', mode: 0o600 });
          return json;
        })();
        pending.set(key, body);
      }
      await route.fulfill({ status: 200, contentType: 'application/json', body: await body });
    },
  );
  return now;
}
