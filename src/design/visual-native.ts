import { chromium } from 'playwright';
import { readFileSync } from 'node:fs';
import { nativeWebNames, surfaceUrl } from '../tools/native-surface-url.js';
import { references } from './visual-reference.js';

const registry = JSON.parse(readFileSync('config/apps.registry.json', 'utf8')).apps as {
  scope: string;
  dir: string;
  url: string;
}[];
const args = process.argv.slice(2);
const label = args.find((x) => x.startsWith('--name='))?.slice(7) ?? 'native';
const suite = references(label, args.includes('--record'));
const port = args.find((x) => x.startsWith('--connect-port='))?.slice(15);
if (port !== undefined && (!/^\d{1,5}$/.test(port) || Number(port) > 65535 || !Number(port)))
  throw Error('Puerto inválido');
const browser = await chromium.launch();
try {
  for (const app of nativeWebNames(registry)) {
    const url = new URL(
      app === 'command-center'
        ? 'http://127.0.0.1:' +
            JSON.parse(readFileSync('.runtime/command-center-ports.json', 'utf8')).ccPort
        : surfaceUrl(app, registry),
    );
    if (port && app === 'vanguard-connect') url.port = port;
    for (const [width, theme] of [
      [390, 'dark'],
      [1440, 'light'],
    ] as const) {
      const page = await browser.newPage({
        viewport: { width, height: 844 },
        locale: 'es-AR',
        deviceScaleFactor: 1,
        reducedMotion: 'reduce',
        serviceWorkers: 'block',
      });
      try {
        page.setDefaultTimeout(12000);
        await page.route('**/*', (route) =>
          ['GET', 'HEAD', 'OPTIONS'].includes(route.request().method())
            ? route.continue()
            : route.abort(),
        );
        await page.addInitScript((theme) => {
          localStorage.setItem('gv-cc-lang', 'es');
          localStorage.setItem('gv-cc-theme', theme);
        }, theme);
        const response = await page.goto(url.href, { waitUntil: 'domcontentloaded' });
        if (!response?.ok()) throw Error(app + ' HTTP ' + response?.status());
        const header = page.locator(app === 'corporate-web' ? 'header' : '.gv-topbar').first();
        await header.waitFor();
        await page.evaluate(() => document.fonts.ready);
        if (
          app !== 'corporate-web' &&
          !(await page.evaluate(
            () =>
              getComputedStyle(document.documentElement)
                .getPropertyValue('--gv-interactions')
                .trim() === '1',
          ))
        )
          throw Error(app + ' sin estilos compartidos');
        const options = {
          animations: 'disabled',
          caret: 'hide',
          style: '.gv-system-state, time, [data-gv-volatile]{visibility:hidden!important}',
        } as const;
        await suite.check(app + '-' + width + '-' + theme, await header.screenshot(options));
        if (args.includes('--viewport'))
          await suite.check(
            app + '-' + width + '-' + theme + '-screen',
            await page.screenshot(options),
          );
      } catch (error) {
        throw new Error(app + ' ' + width + ' ' + String(error));
      } finally {
        await page.close();
      }
    }
    console.log(app);
  }
} finally {
  await browser.close();
}
suite.finish();
