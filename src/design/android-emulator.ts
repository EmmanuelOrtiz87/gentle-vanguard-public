/** Dedicated, disposable AVD only. No default adb target, installation or data reset. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import sharp from 'sharp';

const sdk = process.env.ANDROID_HOME;
assert(sdk, 'Definí ANDROID_HOME');
const adb = join(sdk, 'platform-tools', process.platform === 'win32' ? 'adb.exe' : 'adb');
const run = (...args: string[]) =>
  execFileSync(adb, ['-s', 'emulator-5586', ...args], {
    windowsHide: true,
    timeout: 25000,
    maxBuffer: 16 * 1024 * 1024,
  });
const shell = (...args: string[]) =>
  run('shell', ...args)
    .toString()
    .trim();
assert.equal(run('emu', 'avd', 'name').toString().split('\n')[0].trim(), 'GvQa40');
assert.equal(shell('getprop', 'ro.kernel.qemu'), '1');
assert.equal(shell('getprop', 'sys.boot_completed'), '1');
const dir = join('.runtime', 'gv-visual', 'avd-' + Date.now());
mkdirSync(dir, { recursive: true });
let pkg = '';
function open(activity: string) {
  pkg = activity.split('/')[0];
  assert.match(shell('am', 'start', '-S', '-W', '-n', activity), /Status: ok/);
}
async function find(label: string, clickable?: boolean) {
  // WebView can expose only its root until the accessibility service attaches.
  for (let i = 0; i < 5; i++) {
    await sleep(i ? 350 : 750);
    const file = '/sdcard/gv-hierarchy.xml';
    try {
      if (!shell('uiautomator', 'dump', file).includes(file)) continue;
    } catch (error) {
      // AOSP can reclaim the accessibility process during a cold start. Never reuse a stale dump.
      if (i < 4 && error instanceof Error && 'status' in error && error.status === 137) continue;
      throw error;
    }
    const xml = run('exec-out', 'cat', file).toString();
    for (const [tag] of xml.matchAll(/<node [^>]+>/g)) {
      if (!tag.includes('package="' + pkg + '"') || !tag.includes('text="' + label + '"')) continue;
      const bounds = tag.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/);
      if (!bounds) continue;
      const [left, top, right, bottom] = bounds.slice(1).map(Number);
      if (clickable !== undefined && !tag.includes(' clickable="' + clickable + '"')) continue;
      if (right > left && bottom > top) return { left, top, right, bottom };
    }
  }
  throw Error(pkg + ' · control no visible: ' + label);
}
async function tap(label: string) {
  const b = await find(label, true);
  shell(
    'input',
    'tap',
    String(Math.floor((b.left + b.right) / 2)),
    String(Math.floor((b.top + b.bottom) / 2)),
  );
}
async function shot(name: string) {
  assert(
    shell('dumpsys', 'window')
      .split('\n')
      .some((line) => line.includes('mCurrentFocus') && line.includes(pkg + '/')),
    pkg + ' sin foco',
  );
  await sleep(450);
  const png = run('exec-out', 'screencap', '-p');
  writeFileSync(join(dir, name + '.png'), png);
  console.log('OK', name);
  return png;
}

open('com.gentlevanguard.agenda/gv.mobile.LocalApp');
await find('Preferencias');
const home = await shot('agenda');
for (const label of ['Idioma · ES', 'Cambiar tema']) {
  const b = await find(label);
  const size = Math.round(((b.right - b.left) * 20) / 44);
  const pixels = await sharp(home)
    .extract({
      left: Math.round((b.left + b.right - size) / 2),
      top: Math.round((b.top + b.bottom - size) / 2),
      width: size,
      height: size,
    })
    .greyscale()
    .raw()
    .toBuffer();
  // A missing mask paints a solid square on Chromium 113. A missing icon paints nothing.
  const light = pixels.filter((p) => p > 140).length / pixels.length;
  assert(light > 0.04 && light < 0.75, label + ' sin silueta en tema oscuro: ' + light);
}
await tap('Contactos');
await tap('Nuevo contacto');
await find('Guardar contacto');
const title = await find('Nuevo contacto', false);
const modal = await shot('agenda-contacto');
const { width } = await sharp(modal).metadata();
assert(Math.abs(width - title.left - title.right) <= 4, 'Formulario descentrado');
await tap('Cancelar');

open('com.gentlevanguard.music/gv.mobile.LocalApp');
await tap('Abrir navegación');
await find('Cerrar navegación');
await shot('music-menu');
await tap('Biblioteca');
await find('Abrir navegación');
await shot('music-biblioteca');

open('app.gentlevanguard.deck/.DeckActivity');
await tap('Luz');
await find('Open deck');
await shot('deck-luz');
await tap('Pulso');
await find('Retry on startup');
await shot('deck-pulso');

open('com.gv.englishlab/.MainActivity');
await find('Plan de hoy');
await shot('english-lab');
await tap('Dictado');
await shot('english-lab-dictado');
console.log(dir);
