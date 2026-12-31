/**
 * Compose a direction contact sheet (cover + content side by side) so the owner
 * can judge a visual direction from a single image.
 *
 * Usage: node build/contact-sheet.js <pptxName> <outName> <coverSlide> <contentSlide>
 */

import path from 'node:path';
import { existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import sharp from 'sharp';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DECKS = path.resolve(__dirname, '..');
const PREVIEW = path.join(DECKS, 'output', 'preview');

const [pptxName, outName, coverSlide, contentSlide] = process.argv.slice(2);

if (!pptxName || !outName || !coverSlide || !contentSlide) {
  console.error('usage: node build/contact-sheet.js <pptxName> <outName> <coverSlide> <contentSlide>');
  process.exit(1);
}

const dir = path.join(PREVIEW, pptxName);
const a = path.join(dir, coverSlide);
const b = path.join(dir, contentSlide);
for (const f of [a, b]) {
  if (!existsSync(f)) {
    console.error(`missing slide image: ${f}`);
    process.exit(1);
  }
}

const W = 900; // per-slide width in the sheet
const GAP = 16;
const BG = { r: 6, g: 8, b: 16, alpha: 1 };

const aBuf = await sharp(a).resize({ width: W }).png().toBuffer();
const bBuf = await sharp(b).resize({ width: W }).png().toBuffer();
const aMeta = await sharp(aBuf).metadata();
const bMeta = await sharp(bBuf).metadata();

const H = Math.max(aMeta.height, bMeta.height);
const sheetW = W * 2 + GAP * 3;
const sheetH = H + GAP * 2;

await sharp({ create: { width: sheetW, height: sheetH, channels: 4, background: BG } })
  .composite([
    { input: aBuf, left: GAP, top: GAP },
    { input: bBuf, left: GAP * 2 + W, top: GAP },
  ])
  .png({ compressionLevel: 9 })
  .toFile(path.join(PREVIEW, outName));

console.log(`contact sheet -> ${path.join(PREVIEW, outName)}`);
