/** Live, local audit. Only navigate named views. Never submit forms or invoke device operations. */
import { freezeVisualData } from './visual-data.js';
import { references } from './visual-reference.js';
import { chromium, type Page } from 'playwright';
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { nativeWebNames, surfaceUrl } from '../tools/native-surface-url.js';

const registry = JSON.parse(readFileSync('config/apps.registry.json', 'utf8')).apps as {
  dir: string;
  scope: string;
  url: string;
}[];
const apps = nativeWebNames(registry).filter((name) => name !== 'corporate-web');
const views: Record<string, string[]> = {
  'academy-crm': ['Negocios', 'Sesiones', 'Contactos', 'Configuración'],
  'content-cms': [
    'Generador de QR',
    'Links de WhatsApp',
    'Costos de WhatsApp',
    'Costo de prompts',
    'Redes',
    'Shorts',
  ],
  'gv-agenda': ['Calendario', 'Contactos', 'Recordatorios'],
  'gv-analytics': ['Configuración', 'Historial'],
  'gv-english-lab': ['Dictado', 'Shadowing', 'Monólogo', 'Escritura', 'Chunks', 'Método'],
  'prompt-studio': ['Biblioteca', 'Gemas', 'Evals', 'A/B'],
  'service-desk': ['Laboratorio', 'Conocimiento', 'Conexiones'],
  'voice-studio': ['Cómo crear una buena muestra'],
  archify: ['workflow', 'sequence', 'dataflow'],
};
const width = Number(process.argv.find((a) => a.startsWith('--width='))?.slice(8) ?? '390');
if (![320, 390, 1440].includes(width)) throw Error('Ancho inválido');
const theme = process.argv.includes('--light') ? 'light' : 'dark';
const connectPort = process.argv.find((arg) => arg.startsWith('--connect-port='))?.split('=')[1];
if (
  connectPort !== undefined &&
  (!/^\d{1,5}$/.test(connectPort) || Number(connectPort) < 1 || Number(connectPort) > 65535)
)
  throw Error('Puerto de Connect incorrecto');
const baseline = process.argv.find((arg) => arg.startsWith('--screens='))?.slice(10);
const images = baseline
  ? references(baseline + '-' + width + '-' + theme, process.argv.includes('--record'))
  : undefined;
const out = '.runtime/qa-gv-interactions';
mkdirSync(out, { recursive: true });
const report: unknown[] = [];
let failed = 0;
async function inspect(page: Page, app: string, view: string) {
  if (
    images &&
    (['censor', 'design-hub', 'gv-agenda', 'sandbox-gv', 'gv-analytics'].includes(app) ||
      ['Redes', 'Gemas', 'Shorts'].includes(view))
  ) {
    await page.waitForLoadState('networkidle', { timeout: 20000 });
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
  }
  if (images && app === 'archify' && view === 'inicio')
    await page.locator('select[aria-label="Cargar ejemplo"]').waitFor();
  if (images && app === 'command-center') await page.locator('article.card').first().waitFor();
  if (images && view === 'Shorts') {
    await page.locator('.shorts-readiness-copy').waitFor();
    await page
      .locator('.shorts-readiness-warning[role=status]')
      .waitFor({ state: 'hidden', timeout: 60000 });
  }
  // Dashboard mantiene conexiones activas aun cuando terminó de renderizar.
  if (images && app === 'web-dashboard') {
    await page.locator('main').first().waitFor();
    if (view === 'inicio') {
      await page.locator('.gv-live-status-dot.is-connected').waitFor({ timeout: 60000 });
      await page.locator('[data-gv-hygiene="ready"]').waitFor({ timeout: 60000 });
      await page.locator('[data-gv-runtime="ready"]').first().waitFor();
    }
    if (view === '/tracing')
      await page.locator('main [data-gv-traces-ready]').first().waitFor({ timeout: 60000 });
    if (['/tasks', '/agents', '/timeline'].includes(view))
      await page.locator('[data-gv-connected="true"]').first().waitFor({ timeout: 60000 });
    if (view === '/history')
      await page.locator('[data-testid="history-panel"][aria-busy="false"]').waitFor();
    if (view === '/multi-repo') await page.locator('main time').first().waitFor();
    if (view === '/costs') await page.getByTestId('cost-panel').waitFor();
    await page.waitForFunction(
      () =>
        document.querySelector('main')?.innerText.trim() &&
        !/Cargando|Loading…/.test(document.querySelector('main')!.innerText),
    );
  }
  if (images && ['web-dashboard', 'design-hub'].includes(app)) {
    // Esperar la actualización inicial por socket, sin bloquear los paneles en vivo.
    await page.evaluate(async () => {
      const node = document.querySelector('main') ?? document.body;
      let quiet: number;
      let deadline: number;
      let observer: MutationObserver;
      await new Promise<void>((resolve) => {
        quiet = window.setTimeout(resolve, 750);
        observer = new MutationObserver(() => {
          clearTimeout(quiet);
          quiet = window.setTimeout(resolve, 750);
        });
        deadline = window.setTimeout(resolve, 4000);
        observer.observe(node, { subtree: true, childList: true, characterData: true });
      });
      observer!.disconnect();
      clearTimeout(quiet!);
      clearTimeout(deadline!);
    });
  }
  if (images && (app === 'web-dashboard' || app === 'design-hub')) {
    await page.evaluate(async () => {
      await Promise.all(
        [...document.fonts]
          .filter((face) => /Inter|Poppins/.test(face.family) && face.status === 'loading')
          .map((face) => face.loaded),
      );
    });
  }
  if (images) {
    await page.mouse.move(0, 0);
    await page.evaluate(() => document.fonts.ready);
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
  }
  await page.evaluate(() => document.fonts.ready);
  await page.evaluate(
    () =>
      new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
  );
  const state = await page.evaluate(() => {
    const root = document.documentElement;
    return {
      width: innerWidth,
      theme: root.dataset.theme,
      loaded: getComputedStyle(root).getPropertyValue('--gv-interactions').trim() === '1',
      overflow: root.scrollWidth - innerWidth,
      buttons: Array.from(document.querySelectorAll('button')).filter(
        (e) => e.getClientRects().length,
      ).length,
      fields: Array.from(document.querySelectorAll('input,select,textarea')).filter(
        (e) => e.getClientRects().length,
      ).length,
      dialogs: Array.from(document.querySelectorAll('dialog,[role="dialog"]')).filter(
        (e) => e.getClientRects().length,
      ).length,
      heading: document.querySelector('.gv-topbar')?.getBoundingClientRect().height,
    };
  });
  if (images) {
    const id = app + '-' + Buffer.from(view).toString('hex');
    await images.check(
      id,
      await page.screenshot({
        animations: 'disabled',
        caret: 'hide',
        style: '.gv-system-state,time,[data-gv-volatile]{visibility:hidden!important}',
      }),
    );
  }
  report.push({
    app,
    view,
    connectPort: app === 'vanguard-connect' ? connectPort : undefined,
    ...state,
  });
  if (!state.loaded || state.overflow > 1 || !state.buttons)
    throw Error(view + ' ' + JSON.stringify(state));
}
const browser = await chromium.launch();
try {
  for (const app of apps) {
    const ctx = await browser.newContext({
      locale: 'es-AR',
      viewport: { width, height: 844 },
      reducedMotion: 'reduce',
      serviceWorkers: 'block',
    });
    try {
      const port =
        app === 'command-center'
          ? JSON.parse(readFileSync('.runtime/command-center-ports.json', 'utf8')).ccPort
          : 0;
      let url =
        app === 'command-center' ? 'http://127.0.0.1:' + (port || 8090) : surfaceUrl(app, registry);
      if (app === 'vanguard-connect' && connectPort) {
        const local = new URL(url);
        local.hostname = '127.0.0.1';
        local.port = connectPort;
        url = local.href;
      }
      await ctx.route('**/*', (route) =>
        ['GET', 'HEAD', 'OPTIONS'].includes(route.request().method())
          ? route.continue()
          : route.abort(),
      );
      await ctx.addInitScript((preference) => {
        localStorage.setItem('gv-cc-lang', 'es');
        localStorage.setItem('gv-cc-theme', preference);
      }, theme);
      const capturedAt =
        images && process.argv.includes('--freeze-data')
          ? await freezeVisualData(
              ctx,
              app,
              url,
              '.runtime/gv-visual/' + baseline + '-' + width + '-' + theme + '/reference',
              process.argv.includes('--record'),
            )
          : undefined;
      const page = await ctx.newPage();
      if (capturedAt) await page.clock.setFixedTime(capturedAt);
      page.setDefaultTimeout(12000);
      const loaded = (path: string) =>
        page
          .waitForResponse((r) => new URL(r.url()).pathname === path && r.ok(), { timeout: 60000 })
          .then((r) => r.finished())
          .then((error) => {
            if (error) throw error;
          });
      await Promise.all([
        images && app === 'web-dashboard' && loaded('/api/continuations'),
        page.goto(url, { waitUntil: 'domcontentloaded', timeout: 15000 }),
      ]);
      await page.locator('.gv-topbar').first().waitFor({ state: 'attached' });
      await inspect(page, app, 'inicio');
      if (['censor', 'gv-knowledge-ops', 'gv-music'].includes(app)) {
        const menu = page.locator('.gv-shell-menu').first();
        const nav = page.locator('.gv-view-tabs').first();
        if (width < 640 && (await nav.isVisible())) throw Error('Menú abierto al iniciar');
        const entries = await nav
          .locator('button[data-view]')
          .evaluateAll((els) => els.map((e) => e.getAttribute('data-view')!));
        if (!entries.length) throw Error('Faltan secciones');
        for (const view of entries) {
          if (!(await nav.isVisible())) await menu.click();
          await nav.locator('button[data-view="' + view + '"]').click();
          await inspect(page, app, view);
        }
      }
      for (const name of views[app] ?? []) {
        const item = page.getByRole('button').filter({ hasText: name }).first();
        await Promise.all([
          images && app === 'prompt-studio' && name === 'Gemas' && loaded('/api/gems'),
          item.click(),
        ]);
        await inspect(page, app, name);
      }
      if (app === 'web-dashboard') {
        const paths = Array.from(
          readFileSync('apps/web-dashboard/src/App.tsx', 'utf8').matchAll(/to: '(\/[a-z-]+)'/g),
          (m) => m[1],
        );
        if (!paths.length) throw Error('Faltan rutas de Dashboard');
        for (const path of new Set(paths)) {
          const response = await page.goto(new URL(path, url).href, {
            waitUntil: 'domcontentloaded',
            timeout: 15000,
          });
          if (!response?.ok() || new URL(page.url()).pathname !== path)
            throw Error(path + ' no disponible');
          await page.locator('.gv-topbar').first().waitFor({ state: 'attached' });
          await page
            .locator('main .animate-spin')
            .first()
            .waitFor({ state: 'hidden', timeout: 60000 });
          await inspect(page, app, path);
        }
      }
      if (app === 'design-hub' || app === 'design-gallery') {
        const paths =
          app === 'design-hub'
            ? [
                'components',
                'asset-generator',
                'brand-catalog',
                'documentation',
                'importer',
                'labs',
                'proposals',
                'tokens-editor',
                'v3-editor',
              ].map((name) => 'src/' + name + '/')
            : ['showcase/index.html', 'showcase/social.html'];
        for (const path of paths) {
          const response = await page.goto(new URL(path, url).href, {
            waitUntil: 'domcontentloaded',
          });
          if (!response?.ok()) throw Error(path + ' no disponible');
          await page.locator('.gv-topbar').first().waitFor({ state: 'attached' });
          await inspect(page, app, path);
        }
      }
      if (app === 'gv-agenda') {
        await page.locator('#settingsBtn').click();
        await page.getByRole('dialog').first().waitFor();
        await inspect(page, app, 'preferencias');
        await page.keyboard.press('Escape');
        if (!(await page.locator('#settingsBtn:focus').count()))
          throw Error('No se recuperó el foco');
      }
      console.log('OK', app);
    } catch (error) {
      failed++;
      const message = String(error).split('\n').slice(0, 3).join(' ');
      report.push({ app, message });
      console.error(app, message);
    } finally {
      await ctx.unrouteAll({ behavior: 'wait' });
      await ctx.close();
    }
  }
} finally {
  await browser.close();
  writeFileSync(
    out +
      (connectPort ? '/local-' + connectPort + '-' : '/report-') +
      theme +
      '-' +
      width +
      '.json',
    JSON.stringify(report, null, 2),
  );
}
console.log(report.length + ' observaciones, ' + failed + ' apps con pendientes');
if (failed) process.exitCode = 1;
else images?.finish();
