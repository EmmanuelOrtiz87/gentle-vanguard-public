/** Inspect trusted local APKs. Exercise bundled pages in mobile Chromium without device access. */
import { execFileSync } from 'node:child_process';
import { resolve, extname } from 'node:path';
import { chromium } from 'playwright';
import { references } from './visual-reference.js';

const options = process.argv.slice(2);
const name = options.find((arg) => arg.startsWith('--name='))?.slice(7) ?? 'android';
const archives = options.filter((arg) => arg.endsWith('.apk'));
if (archives.length !== 3) throw Error('Pasá los APK locales de Agenda, Music y Deck');
const capture = references(name, options.includes('--record'));
const mime: Record<string, string> = {
  '.woff2': 'font/woff2',
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.json': 'application/json',
  '.html': 'text/html',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webmanifest': 'application/manifest+json',
};
const browser = await chromium.launch();
try {
  for (const app of ['Deck', 'Agenda', 'Music']) {
    const file = archives.find((f) => f.includes('GV-' + app + '-'));
    if (!file) throw Error('Falta ' + app);
    const apk = resolve(file);
    const read = (args: string[]) =>
      execFileSync('tar', args, { windowsHide: true, maxBuffer: 24 * 1024 * 1024 });
    const entries = new Set(read(['-tf', apk]).toString().split(/\r?\n/));
    const needed =
      app === 'Deck'
        ? [
            'res/drawable/gv_brand.png',
            'res/font/gv_poppins_bold.ttf',
            'res/drawable/quick_key.xml',
            'res/drawable/quick_key_light.xml',
          ]
        : ['assets/index.html'];
    for (const path of ['AndroidManifest.xml', 'classes.dex', ...needed]) {
      if (!entries.has(path)) throw Error(app + ' sin ' + path);
    }
    if (app === 'Deck') {
      console.log('Deck: recursos nativos presentes. Sin renderizar Views.');
      continue;
    }
    const assets = new Map<string, Buffer>();
    for (const width of [320, 390])
      for (const theme of ['light', 'dark']) {
        const ctx = await browser.newContext({
          isMobile: true,
          hasTouch: true,
          viewport: { width, height: 844 },
          deviceScaleFactor: 1,
          locale: 'es-AR',
          colorScheme: theme as 'dark' | 'light',
          reducedMotion: 'reduce',
          serviceWorkers: 'block',
        });
        const origin = 'https://appassets.androidplatform.net';
        await ctx.route('**/*', async (route) => {
          const url = new URL(route.request().url());
          const path = 'assets' + url.pathname;
          if (
            url.origin !== origin ||
            route.request().method() !== 'GET' ||
            !/^assets\/[\w./-]+$/.test(path) ||
            !entries.has(path)
          )
            return route.abort();
          if (!assets.has(path)) assets.set(path, read(['-xOf', apk, path]));
          await route.fulfill({
            body: assets.get(path),
            contentType: mime[extname(path)] ?? 'application/octet-stream',
          });
        });
        const page = await ctx.newPage();
        const errors: string[] = [];
        page.on('pageerror', (e) => errors.push(e.message));
        await page.addInitScript((t) => {
          localStorage.setItem('gv-cc-theme', t);
          localStorage.setItem('gv-cc-lang', 'es');
        }, theme);
        await page.goto(origin + '/index.html', { waitUntil: 'networkidle' });
        await page.locator('.gv-topbar').first().waitFor({ timeout: 6000 });
        await page.evaluate(() => document.fonts.ready);
        const state = await page.evaluate(() => {
          const root = document.documentElement;
          return {
            theme: root.dataset.theme,
            overflow: root.scrollWidth - innerWidth,
            width: innerWidth,
            controls: getComputedStyle(root).getPropertyValue('--gv-interactions').trim(),
            buttons: [...document.querySelectorAll('button')].filter(
              (b) => b.getClientRects().length,
            ).length,
          };
        });
        if (
          errors.length ||
          state.width !== width ||
          state.theme !== theme ||
          state.overflow > 1 ||
          state.controls !== '1' ||
          !state.buttons
        )
          throw Error(app + ' ' + JSON.stringify({ state, errors }));
        await capture.check(
          app.toLowerCase() + '-' + width + '-' + theme,
          await page.screenshot({
            animations: 'disabled',
            caret: 'hide',
            style: 'time,.gv-system-state{visibility:hidden!important}',
          }),
        );
        await ctx.close();
      }
  }
  capture.finish();
} finally {
  await browser.close();
}
