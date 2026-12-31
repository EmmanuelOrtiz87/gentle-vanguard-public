/** Windows only. Run explicitly with node --import tsx tests/smoke/gv-deck.ts.
 * Use the repository's QR lab with its own Chromium dependency and a disposable host.
 * No USB, credentials, profiles or running editor from the user's installation.
 */
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { runNpxTsxSync } from '../../src/core/run-command.js';
import { probePort } from '../../src/ops/apps-health-report.js';

const root = resolve(import.meta.dirname, '../..');
const source = join(root, 'apps/gv-deck/source/personal');
const jar = 'android/out/zxing-3.5.4.jar';
const reader = process.env.GVDECK_ZXING || resolve(root, '../GV-Deck/personal', jar);
const sdk = resolve(root, '../gvd-dotnet/dotnet.exe');
if (process.platform !== 'win32') throw Error('GV Deck requires the installed Windows host');
if (!existsSync(reader)) throw Error('Set GVDECK_ZXING to the pinned ZXing 3.5.4 jar');
if ((await probePort(8393)) || (await probePort(8394))) throw Error('GV Deck lab ports in use');

const runtime = join(root, '.runtime');
mkdirSync(runtime, { recursive: true });
const lab = mkdtempSync(join(runtime, 'deck-smoke-'));
try {
  const script = 'validation/qr-lab.ts';
  for (const file of [
    script,
    'validation/telemetry-field.ts',
    'validation/LabDecode.java',
    'validation/NativePairLab.java',
    'android/PinnedPc.java',
    'android/QrData.java',
    'android/Endpoint.java',
    'desktop/PairQr.cs',
    jar,
  ]) {
    const dest = join(lab, file);
    mkdirSync(dirname(dest), { recursive: true });
    copyFileSync(file === jar ? reader : join(source, file), dest);
  }
  // qr-lab validates the jar digest before javac and tears down its host in finally.
  const result = runNpxTsxSync(join(lab, script), [], {
    env: {
      ...process.env,
      GVDECK_DOTNET: process.env.GVDECK_DOTNET || (existsSync(sdk) ? sdk : 'dotnet'),
    },
    stdio: 'inherit',
    timeout: 240000,
  });
  if (result.status !== 0) throw Error('GV Deck QR lab failed');
} finally {
  rmSync(lab, { recursive: true, force: true });
}
