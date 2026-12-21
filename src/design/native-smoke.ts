/** Validate the built application. No external ports, profiles or installs. */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { mkdirSync, readFileSync } from 'node:fs';
import { chromium } from 'playwright';

const cwd = process.cwd();
const local = createRequire(join(cwd, 'package.json'));
const { preview } = await import(pathToFileURL(local.resolve('vite')).href);
const server = await preview({ root: cwd, preview: { host: '127.0.0.1', port: 0, open: false } });
const browser = await chromium.launch({ headless: true }).catch(async (error) => {
  await server.close();
  throw error;
});
const screenshots = join(cwd, '.runtime', 'native');
mkdirSync(screenshots, { recursive: true });
try {
  const address = server.httpServer.address();
  assert(address && typeof address !== 'string');
  const canonical = await browser.newPage();
  await canonical.addStyleTag({
    content: readFileSync(
      new URL('../../packages/gv-design-system/dist/tokens.css', import.meta.url),
      'utf8',
    ),
  });
  for (const width of [320, 390, 768, 1440]) {
    const page = await browser.newPage({
      viewport: { width, height: 860 },
      reducedMotion: 'reduce',
    });
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto('http://127.0.0.1:' + address.port + '/');
    const lang = page.locator('.gv-lang-dropdown-toggle');
    await lang.waitFor({ timeout: 6000 });
    await lang.focus();
    await page.keyboard.press('Enter');
    await page.locator('.gv-lang-dropdown-menu').waitFor();
    await page.keyboard.press('Escape');
    assert(
      await lang.evaluate(
        (el) => el === document.activeElement && el.getAttribute('aria-expanded') === 'false',
      ),
    );
    for (const [code, name] of [
      ['en', 'English'],
      ['pt', 'Português'],
      ['es', 'Español'],
    ] as const) {
      await lang.click();
      await page.getByRole('button', { name: new RegExp(name) }).click();
      assert.equal(await page.evaluate(() => localStorage.getItem('gv-cc-lang')), code);
      for (const theme of ['light', 'dark']) {
        await page.locator('.gv-theme-toggle').click();
        await page.reload();
        await page
          .locator('html[lang="' + code + '"][data-theme="' + theme + '"] .gv-footer')
          .waitFor({ timeout: 4000 });
        await canonical.evaluate((t) => {
          document.documentElement.dataset.theme = t;
          document.body.style.backgroundColor = 'var(--gv-bg)';
        }, theme);
        const expected = await canonical.evaluate(
          () => getComputedStyle(document.body).backgroundColor,
        );
        await page.waitForFunction(
          (color) =>
            getComputedStyle(document.querySelector('.gv-app-shell')!).backgroundColor === color,
          expected,
          { timeout: 3000 },
        );
        const result = await page.evaluate(async () => {
          await document.fonts.ready;
          const brand = document.querySelector<HTMLImageElement>('.gv-topbar .gv-brand-logo')!;
          const text = document.querySelector('.gv-topbar .gv-brand-wordmark')!;
          const gradient = getComputedStyle(text.querySelector('span')!).backgroundImage;
          const controls = Array.from(
            document.querySelectorAll<HTMLElement>('.gv-topbar button,.gv-topbar a'),
          ).filter((el) => el.offsetWidth);
          return {
            bg: getComputedStyle(document.querySelector('.gv-app-shell')!).backgroundColor,
            logo: brand.naturalWidth > 0 && brand.width === 32 && brand.height === 32,
            identity:
              getComputedStyle(document.documentElement)
                .getPropertyValue('--gv-interactions')
                .trim() === '1' &&
              text.textContent?.trim() === 'GentleVanguard' &&
              gradient.includes('gradient'),
            fonts: ['Poppins', 'Inter'].every((name) =>
              Array.from(document.fonts).some(
                (f) => f.family.includes(name) && f.status === 'loaded',
              ),
            ),
            fit:
              document.documentElement.scrollWidth <= innerWidth &&
              controls.every(
                (el) =>
                  el.scrollWidth <= el.clientWidth + 1 &&
                  el.getBoundingClientRect().right <= innerWidth + 1,
              ),
            named: controls.every((el) =>
              Boolean(el.getAttribute('aria-label') || el.innerText.trim()),
            ),
          };
        });
        assert.deepEqual(
          result,
          { bg: expected, logo: true, identity: true, fonts: true, fit: true, named: true },
          JSON.stringify({ width, code, theme, result }),
        );
        if (code === 'es')
          await page.screenshot({ path: join(screenshots, theme + '-' + width + '.png') });
      }
    }
    assert.deepEqual(errors, []);
    await page.close();
    console.log(width, 'OK · es/en/pt · light/dark');
  }
} finally {
  await browser.close();
  await server.close();
}
