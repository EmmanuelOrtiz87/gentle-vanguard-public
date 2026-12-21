import test from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import sharp from 'sharp';
import { chromium } from 'playwright';
import { build } from 'esbuild';
import { difference } from '../../src/design/visual-reference.js';

test('comparison detects resized and changed pixels, ignores small channel noise', async () => {
  const sample = (r: number, width = 30) =>
    sharp({ create: { width, height: 20, channels: 3, background: { r, g: 2, b: 3 } } })
      .png()
      .toBuffer();
  const original = await sample(20);
  assert.equal((await difference(original, original)).changed, 0);
  assert.equal((await difference(original, await sample(23))).changed, 0);
  assert.equal((await difference(original, await sample(60))).changed, 1);
  assert.equal((await difference(original, await sample(20, 40))).resized, true);
});

test('GV controls expose names, status, error, cancel, focus return and confirmation', async () => {
  const modules = resolve('apps/academy-crm/node_modules');
  const bundle = await build({
    bundle: true,
    write: false,
    define: { 'process.env.NODE_ENV': '"production"' },
    jsx: 'automatic',
    alias: { react: resolve(modules, 'react'), 'react-dom': resolve(modules, 'react-dom') },
    stdin: {
      loader: 'tsx',
      resolveDir: process.cwd(),
      contents: `
 import {useState} from 'react';
 import {createRoot} from 'react-dom/client';
 import {ConfirmDialog,Field,EmptyState,Notice,Glyph,glyphs} from './packages/gv-design-system/src/react/Controls';
 function Example(){const [open,show]=useState(false);const [message,set]=useState('');
 return <><Field label="Nombre" error="Falta el nombre"/><Notice>{message}</Notice>
 <EmptyState>Sin datos</EmptyState>
 {glyphs.map(name=><Glyph name={name} key={name}/>)}
 <button onClick={()=>show(true)}>Abrir</button>
 {open&&<ConfirmDialog cancel="Cancelar" confirm="Aceptar" title="¿Continuar?" onResult={ok=>{show(false);set(ok?'Listo':'Cancelado')}}>Revisá los cambios.</ConfirmDialog>}</>}
 createRoot(document.body).render(<Example/>);`,
    },
  });
  const browser = await chromium.launch();
  try {
    const p = await browser.newPage({
      viewport: { width: 320, height: 640 },
      reducedMotion: 'reduce',
    });
    p.setDefaultTimeout(4000);
    await p.setContent('<html data-theme="dark" lang="es"><body></body></html>');
    for (const css of ['dist/tokens.css', 'src/shell/interactions.css'])
      await p.addStyleTag({ path: 'packages/gv-design-system/' + css });
    await p.addScriptTag({ content: bundle.outputFiles[0].text });
    await p.getByLabel('Nombre').waitFor();
    const transitions = await p
      .locator('body')
      .evaluate((body) => getComputedStyle(body).transitionProperty.split(/,\s*/));
    assert(
      !transitions.some((name) => ['all', 'width', 'padding', 'gap'].includes(name)),
      'Reducir movimiento debe evitar transiciones de geometría',
    );
    assert.equal(await p.getByLabel('Nombre').getAttribute('aria-invalid'), 'true');
    assert.equal(await p.getByRole('alert').innerText(), 'Falta el nombre');
    assert.ok(
      await p
        .locator('[data-gv-icon]')
        .evaluateAll(
          (icons) =>
            icons.length >= 14 && icons.every((el) => getComputedStyle(el).maskImage !== 'none'),
        ),
    );
    const trigger = p.getByRole('button', { name: 'Abrir' });
    for (const confirm of [false, true]) {
      await trigger.click();
      await p.getByRole('dialog', { name: '¿Continuar?' }).waitFor();
      assert.equal(await p.locator(':focus').innerText(), 'Cancelar');
      if (confirm) await p.getByText('Aceptar').click();
      else await p.keyboard.press('Escape');
      await p
        .getByRole('status')
        .getByText(confirm ? 'Listo' : 'Cancelado')
        .waitFor();
      assert.equal(await p.locator(':focus').innerText(), 'Abrir');
    }
    assert.equal(await p.evaluate(() => document.documentElement.scrollWidth), 320);
  } finally {
    await browser.close();
  }
});

test('standalone confirmations require explicit acceptance and return focus', async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 320, height: 600 } });
    await page.setContent(
      '<html lang="es"><body><button id="trigger">Abrir</button></body></html>',
    );
    await page.addScriptTag({ path: resolve('apps/gv-english-lab/public/gv-dialogs.js') });
    await page.addScriptTag({
      content: `document.getElementById("trigger").onclick = async () => {
      document.body.dataset.result = String(await GVDialogs.confirmAction("<b>test</b>"));
    }`,
    });
    for (const [lang, cancel, ok] of [
      ['es', 'Cancelar', 'Confirmar'],
      ['en', 'Cancel', 'Confirm'],
      ['pt', 'Cancelar', 'Confirmar'],
    ]) {
      await page.evaluate((l) => (document.documentElement.lang = l), lang);
      await page.click('#trigger');
      assert.equal(await page.locator('dialog :focus').textContent(), cancel);
      assert.equal(await page.locator('dialog p').textContent(), '<b>test</b>');
      await page.keyboard.press('Escape');
      await page.waitForSelector('dialog', { state: 'detached' });
      assert.equal(await page.getAttribute('body', 'data-result'), 'false');
      assert.equal(await page.locator(':focus').getAttribute('id'), 'trigger');
      await page.click('#trigger');
      await page.getByRole('button', { name: ok, exact: true }).click();
      await page.waitForSelector('dialog', { state: 'detached' });
      assert.equal(await page.getAttribute('body', 'data-result'), 'true');
    }
  } finally {
    await browser.close();
  }
});
