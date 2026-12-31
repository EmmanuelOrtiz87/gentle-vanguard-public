/**
 * Hero cover assets.
 *
 * The AI-generated heroes (assets/generated/hero-<key>.jpg) are 16:9 artwork
 * with the light on the right and negative space on the left. A cover slide
 * needs the opposite: text on the left, artwork on the right.
 *
 * This script bakes the transition INTO the image (crop to the exact slide
 * ratio + a navy scrim ramp) instead of stacking semi-transparent shapes in
 * PPTX: PowerPoint has no gradient fill, and a stack of solid rectangles
 * leaves visible bands.
 *
 * Usage: node build/hero-assets.js
 */

import { readdir, readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import sharp from 'sharp';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const DECKS_DIR = path.resolve(__dirname, '..');
export const ASSET_GEN = path.join(DECKS_DIR, 'assets', 'generated');

const W = 1920;
const H = 1080;
const NAVY = { r: 0x0b, g: 0x10, b: 0x20 };

/** Smooth 0..1 ramp. */
function smoothstep(t) {
  const x = Math.min(1, Math.max(0, t));
  return x * x * (3 - 2 * x);
}

/**
 * Horizontal scrim: opaque navy over the text column, fading out before the
 * artwork. The hold keeps the title area flat enough for 4.5:1 body contrast.
 */
function horizontalAlpha(t) {
  if (t <= 0.26) return 0.92;
  if (t >= 0.72) return 0.1;
  return 0.92 + (0.1 - 0.92) * smoothstep((t - 0.26) / 0.46);
}

/** Bottom ramp so the meta strip and the version stamp stay readable. */
function bottomAlpha(t) {
  if (t <= 0.72) return 0;
  return 0.45 * smoothstep((t - 0.72) / 0.28);
}

/** Build the RGBA scrim layer. */
function scrimBuffer() {
  const buf = Buffer.alloc(W * H * 4);
  for (let y = 0; y < H; y += 1) {
    const bt = bottomAlpha(y / H);
    for (let x = 0; x < W; x += 1) {
      const a = Math.max(horizontalAlpha(x / W), bt);
      const i = (y * W + x) * 4;
      buf[i] = NAVY.r;
      buf[i + 1] = NAVY.g;
      buf[i + 2] = NAVY.b;
      buf[i + 3] = Math.round(a * 255);
    }
  }
  return buf;
}

export async function buildHeroAssets() {
  await mkdir(ASSET_GEN, { recursive: true });
  const files = (await readdir(ASSET_GEN)).filter((f) => /^hero-.+\.(jpg|jpeg|png)$/i.test(f));
  if (!files.length) {
    console.log('No hero sources found in assets/generated - nothing to compose.');
    return [];
  }
  const scrim = await sharp(scrimBuffer(), { raw: { width: W, height: H, channels: 4 } })
    .png()
    .toBuffer();

  const out = [];
  for (const file of files) {
    const key = path.basename(file).replace(/^hero-/, '').replace(/\.(jpg|jpeg|png)$/i, '');
    const src = path.join(ASSET_GEN, file);
    const dest = path.join(ASSET_GEN, `cover-hero-${key}.png`);

    const base = await sharp(src)
      .resize(W, H, { fit: 'cover', position: 'centre' })
      .toBuffer();

    const composed = await sharp(base)
      .composite([{ input: scrim, blend: 'over' }])
      .png({ compressionLevel: 9 })
      .toBuffer();

    await writeFile(dest, composed);
    const meta = await sharp(dest).metadata();
    out.push({ key, dest, width: meta.width, height: meta.height });
    console.log(`composed cover-hero-${key}.png (${meta.width}x${meta.height})`);
  }
  return out;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const res = await buildHeroAssets();
  if (!res.length) process.exit(0);
}
