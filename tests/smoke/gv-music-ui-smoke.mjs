import assert from 'node:assert/strict';
import pkg from '../../apps/gv-music/package.json' with { type: 'json' };
import { chromium } from 'playwright';

// A full second of PCM. A four-byte RIFF prefix can create a row but cannot play.
function wavSample() {
  const rate = 16000;
  const bytes = Buffer.alloc(44 + rate * 2);
  bytes.write('RIFF');
  bytes.writeUInt32LE(bytes.length - 8, 4);
  bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(rate, 24);
  bytes.writeUInt32LE(rate * 2, 28);
  bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write('data', 36);
  bytes.writeUInt32LE(rate * 2, 40);
  for (let i = 0; i < rate; i++)
    bytes.writeInt16LE(Math.round(900 * Math.sin((2 * Math.PI * 440 * i) / rate)), 44 + i * 2);
  return bytes;
}

const baseUrl = process.env.GV_MUSIC_URL ?? 'http://127.0.0.1:1420/';
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage();
const errors = [];
page.on('pageerror', (error) => errors.push(error.message));

try {
  await page.goto(baseUrl, { waitUntil: 'networkidle' });
  assert.ok((await page.locator('.gv-footer').innerText()).includes(`v${pkg.version} ·`));
  await page.getByRole('button', { name: 'Conexiones' }).click();
  assert.equal(await page.locator('#settings-view').isVisible(), true);
  const cards = page.locator('#provider-list .provider-card');
  assert.equal(await cards.count(), 8);
  const spotify = cards.filter({ hasText: 'Spotify Podcasts' });
  assert.equal(await spotify.locator('a').getAttribute('href'), 'https://open.spotify.com/');
  assert.equal(await spotify.locator('button').count(), 0);
  for (const href of await cards
    .locator('a')
    .evaluateAll((links) => links.map((link) => link.getAttribute('href')))) {
    assert.match(href, /^https:\/\//u);
  }
  await page.getByRole('button', { name: 'Configurar' }).first().click();
  assert.match(
    await page.locator('#provider-list .provider-card').first().textContent(),
    /Configurado/u,
  );
  assert.match(
    await page.locator('#app-toast').textContent(),
    /Configuración guardada localmente/u,
  );
  await page.getByRole('button', { name: 'Configurar API key' }).click();
  // El diálogo abre tras el fetch asíncrono al proxy local: esperar, no asumir.
  await page.locator('#action-dialog').waitFor({ state: 'visible', timeout: 5000 });
  assert.equal(await page.locator('#action-dialog').isVisible(), true);
  assert.equal(await page.locator('#action-input').getAttribute('type'), 'password');
  await page.getByRole('button', { name: 'Cancelar' }).click();

  await page.getByRole('button', { name: 'Descubrir' }).click();
  await page.locator('#catalog-search').fill('ambient');
  await page.getByRole('button', { name: 'Buscar catálogo' }).click();
  await page.waitForSelector('#catalog-list .library-row', { timeout: 15000 });
  assert.ok((await page.locator('#catalog-list .library-row').count()) > 0);
  await page.locator('#catalog-source').selectOption('archive');
  await page.waitForFunction(
    () => document.querySelector('#catalog-status')?.textContent?.includes('Internet Archive'),
    { timeout: 30000 },
  );
  assert.ok((await page.locator('#catalog-list .library-row').count()) > 0);

  await page.getByRole('button', { name: 'Inicio' }).click();
  assert.match(await page.locator('#home-view').textContent(), /Tu espacio empieza aquí/u);
  await page.locator(".nav-item[data-view='library']").click();
  assert.match(await page.locator('#library-list').textContent(), /Tu biblioteca está vacía/u);
  await page.locator('#local-files').setInputFiles({
    name: 'gv-local-test.wav',
    mimeType: 'audio/wav',
    buffer: wavSample(),
  });
  const row = page.locator('#library-list .library-row');
  await row.waitFor({ state: 'visible' });
  assert.equal(await row.count(), 1);
  await page.evaluate(() => {
    document.addEventListener(
      'ended',
      (event) => {
        if (event.target instanceof HTMLAudioElement && event.target.duration === 1)
          document.body.dataset.wavPlayed = 'true';
      },
      true,
    );
  });
  await row.locator('[data-play-track]').click();
  await page.waitForFunction(
    () => {
      const audio = document.querySelector('audio');
      return audio && !audio.error && audio.duration === 1 && audio.currentTime > 0;
    },
    null,
    { timeout: 8000 },
  );
  await page.waitForFunction(() => document.body.dataset.wavPlayed === 'true', null, {
    timeout: 5000,
  });
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ ok: true, libraryTracks: 1 }, null, 2));
} finally {
  await browser.close();
}
