import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createNative } from '../../src/design/create-native.js';

const icon =
  'assets/brand/gentle-vanguard/v2/raster/official/derived/gv-icon-official-transparent.png';
const deck = 'apps/gv-deck/source/personal/';
const source = (name: string) => readFileSync(deck + name, 'utf8');

test('Deck usa los recursos originales y conserva las medidas de marca', () => {
  assert.ok(readFileSync(deck + 'android/res/drawable/gv_brand.png').equals(readFileSync(icon)));
  assert.ok(
    readFileSync(deck + 'android/res/font/gv_poppins_bold.ttf').equals(
      readFileSync('docs/presentations/decks/assets/fonts/Poppins-700.ttf'),
    ),
  );
  assert.match(
    source('desktop/GVDeck.csproj'),
    /EmbeddedResource Include="..\/android\/res\/font\/gv_poppins_bold.ttf"/,
  );
  const toolbar = source('desktop/Toolbar.cs');
  assert.ok(toolbar.includes('LogicalToDeviceUnits(32)'));
  assert.ok(toolbar.includes('new Font(family, 12.75f, FontStyle.Bold)'));
  const board = source('android/NativeBoard.java');
  assert.ok(toolbar.includes('Primary => Color.FromArgb(124,58,237)'));
  assert.ok(source('android/DeckActivity.java').includes('if (primary) bg.setColor(0xff7c3aed)'));
  assert.ok(board.includes('app.dp(32),app.dp(32)'));
  assert.ok(board.includes('getFont(R.font.gv_poppins_bold)'));
  const css = readFileSync('packages/gv-design-system/dist/tokens.css', 'utf8');
  for (const [field, token] of [
    ['Canvas', 'bg'],
    ['Ink', 'text'],
  ]) {
    const colors = Array.from(
      css.matchAll(new RegExp('--gv-' + token + ':\\s*#([a-f0-9]{6});', 'gi')),
      (m) =>
        m[1]
          .match(/../g)!
          .map((hex) => parseInt(hex, 16))
          .join(','),
    );
    assert.equal(colors.length, 2);
    assert.ok(
      toolbar.includes(
        field + ' => light ? Color.FromArgb(' + colors[1] + ') : Color.FromArgb(' + colors[0] + ')',
      ),
    );
  }
});

test('El generador conserva Shell, el icono y la versión inicial sin sobrescribir aplicaciones', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'gv-shell-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  assert.throws(() => createNative('../fuera', 'GV Demo', root));
  for (const id of ['gv-1demo', 'gv-demo--dos', 'gv-demo-', 'gv-' + 'a'.repeat(46)]) {
    assert.throws(() => createNative(id, 'GV Demo', root));
  }
  assert.throws(() => createNative('gv-demo', '<script>', root));
  const app = createNative('gv-demo', 'GV Demo', root);
  assert.throws(() => createNative('gv-demo', 'Cambio', root), { code: 'EEXIST' });
  const read = (path: string) => readFileSync(join(app, path), 'utf8');
  assert.equal(JSON.parse(read('package.json')).version, '0.1.0');
  assert.equal(JSON.parse(read('public/manifest.webmanifest')).name, 'GV Demo');
  assert.ok(read('src/main.tsx').includes('src/shell/interactions.css'));
  assert.ok(read('src/main.tsx').includes('<Shell appName="GV Demo"'));
  assert.ok(readFileSync(join(app, 'public', icon)).equals(readFileSync(icon)));
});
