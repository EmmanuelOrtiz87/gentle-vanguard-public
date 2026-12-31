/**
 * Brand asset pipeline for the GentleVanguard deck canon.
 *
 * Generates, once, the raster assets a PPTX needs but PptxGenJS cannot express
 * natively (gradients, glows, grid textures) and rasterizes the repository's own
 * architecture diagrams so the decks can embed real, verifiable stack diagrams.
 *
 * Everything is derived from the canon: the 3-stop brand gradient
 * (#6E4DEB -> #7B63E8 -> #06B6D4) and the midnight navy surface.
 *
 * Run: node build/assets.js
 */

import { mkdir, writeFile, readFile, access } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readdir } from 'node:fs/promises';
import sharp from 'sharp';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const DECKS_DIR = path.resolve(__dirname, '..');
export const REPO = path.resolve(DECKS_DIR, '..', '..', '..');
export const ASSETS = path.join(DECKS_DIR, 'assets');
export const GEN = path.join(ASSETS, 'generated');
export const ICONS = path.join(ASSETS, 'icons');
export const DIAGRAMS = path.join(ASSETS, 'diagrams');

const BRAND = { violet: '#6E4DEB', violetMid: '#7B63E8', cyan: '#06B6D4', navy: '#0B1020', deep: '#090C11' };

async function ensureDirs() {
  for (const d of [ASSETS, GEN, ICONS, DIAGRAMS]) await mkdir(d, { recursive: true });
}

/* ------------------------------------------------------------------ *
 * SVG builders
 * ------------------------------------------------------------------ */

function gridSvg(w, h, step, opacity) {
  let lines = '';
  for (let x = 0; x <= w; x += step) lines += `<line x1="${x}" y1="0" x2="${x}" y2="${h}"/>`;
  for (let y = 0; y <= h; y += step) lines += `<line x1="0" y1="${y}" x2="${w}" y2="${y}"/>`;
  return `<g stroke="#ffffff" stroke-width="1" opacity="${opacity}" fill="none">${lines}</g>`;
}

/** Cover backdrop: midnight navy + brand gradient sweep + dual glow + technical grid. */
function coverBackdropSvg(w = 1920, h = 1080) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
  <defs>
    <linearGradient id="sweep" x1="0" y1="1" x2="1" y2="0">
      <stop offset="0%" stop-color="${BRAND.violet}" stop-opacity="0.55"/>
      <stop offset="52%" stop-color="${BRAND.violetMid}" stop-opacity="0.32"/>
      <stop offset="100%" stop-color="${BRAND.cyan}" stop-opacity="0.5"/>
    </linearGradient>
    <radialGradient id="glowV" cx="0.18" cy="0.12" r="0.62">
      <stop offset="0%" stop-color="${BRAND.violet}" stop-opacity="0.42"/>
      <stop offset="100%" stop-color="${BRAND.violet}" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="glowC" cx="0.88" cy="0.92" r="0.66">
      <stop offset="0%" stop-color="${BRAND.cyan}" stop-opacity="0.34"/>
      <stop offset="100%" stop-color="${BRAND.cyan}" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="fade" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="${BRAND.navy}" stop-opacity="1"/>
      <stop offset="55%" stop-color="${BRAND.navy}" stop-opacity="0.55"/>
      <stop offset="100%" stop-color="${BRAND.navy}" stop-opacity="0"/>
    </linearGradient>
  </defs>
  <rect width="${w}" height="${h}" fill="${BRAND.navy}"/>
  <rect width="${w}" height="${h}" fill="url(#glowV)"/>
  <rect width="${w}" height="${h}" fill="url(#glowC)"/>
  ${gridSvg(w, h, 48, 0.045)}
  <path d="M0 ${h} L${w * 0.42} ${h * 0.16} L${w} ${h * 0.62} L${w} ${h} L0 ${h} Z" fill="url(#sweep)" opacity="0.30"/>
  <rect width="${w}" height="${h}" fill="url(#fade)" opacity="0.55"/>
</svg>`;
}

/** Light cover backdrop: white field with the brand gradient sweep as a corner block. */
function coverBackdropLightSvg(w = 1920, h = 1080) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
  <defs>
    <linearGradient id="sweepL" x1="0" y1="1" x2="1" y2="0">
      <stop offset="0%" stop-color="${BRAND.violet}" stop-opacity="0.30"/>
      <stop offset="52%" stop-color="${BRAND.violetMid}" stop-opacity="0.18"/>
      <stop offset="100%" stop-color="${BRAND.cyan}" stop-opacity="0.26"/>
    </linearGradient>
    <linearGradient id="fadeL" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="#ffffff" stop-opacity="1"/>
      <stop offset="58%" stop-color="#ffffff" stop-opacity="0.82"/>
      <stop offset="100%" stop-color="#ffffff" stop-opacity="0"/>
    </linearGradient>
  </defs>
  <rect width="${w}" height="${h}" fill="#ffffff"/>
  <rect width="${w}" height="${h}" fill="url(#sweepL)"/>
  ${gridSvg(w, h, 48, 0.05)}
  <rect width="${w}" height="${h}" fill="url(#fadeL)"/>
</svg>`;
}

/** Content slide backdrop: near-flat navy with a faint grid and a corner glow. */
function contentBackdropSvg(w = 1920, h = 1080) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
  <defs>
    <radialGradient id="cg" cx="0.95" cy="0.05" r="0.7">
      <stop offset="0%" stop-color="${BRAND.cyan}" stop-opacity="0.13"/>
      <stop offset="100%" stop-color="${BRAND.cyan}" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="pg" cx="0.05" cy="1" r="0.7">
      <stop offset="0%" stop-color="${BRAND.violet}" stop-opacity="0.15"/>
      <stop offset="100%" stop-color="${BRAND.violet}" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="${w}" height="${h}" fill="${BRAND.navy}"/>
  ${gridSvg(w, h, 64, 0.03)}
  <rect width="${w}" height="${h}" fill="url(#cg)"/>
  <rect width="${w}" height="${h}" fill="url(#pg)"/>
</svg>`;
}

/** Light variant backdrop for the light theme. */
function lightBackdropSvg(w = 1920, h = 1080) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
  <defs>
    <linearGradient id="lg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#ffffff" stop-opacity="0.9"/>
      <stop offset="100%" stop-color="#e8edf6" stop-opacity="0.9"/>
    </linearGradient>
  </defs>
  <rect width="${w}" height="${h}" fill="url(#lg)"/>
  ${gridSvg(w, h, 64, 0.05)}
</svg>`;
}

/** The official 3-stop brand gradient as a standalone bar. */
function gradientBarSvg(w = 1200, h = 40) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
  <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="0">
    <stop offset="0%" stop-color="${BRAND.violet}"/>
    <stop offset="52%" stop-color="${BRAND.violetMid}"/>
    <stop offset="100%" stop-color="${BRAND.cyan}"/>
  </linearGradient></defs>
  <rect width="${w}" height="${h}" fill="url(#g)"/>
</svg>`;
}

/* ------------------------------------------------------------------ *
 * Pipeline
 * ------------------------------------------------------------------ */

async function writePng(svg, outPath, width) {
  const buf = Buffer.from(svg);
  let img = sharp(buf, { density: 384 });
  if (width) img = img.resize({ width });
  await img.png({ compressionLevel: 9 }).toFile(outPath);
  return outPath;
}

/**
 * Rasterize the canonical transparent brand icon.
 * The official bitmap carries a dark plate; BRAND-KIT mandates the transparent
 * SVG whenever the bitmap shows that plate (topbars, covers, footers).
 */
async function rasterizeBrandIcon() {
  const src = path.join(REPO, 'assets', 'brand', 'gentle-vanguard', 'v2', 'svg', 'icons', 'gv-transparent.svg');
  if (!existsSync(src)) return null;
  const svg = await readFile(src, 'utf8');
  const out = path.join(GEN, 'gv-icon-transparent.png');
  await sharp(Buffer.from(svg), { density: 600 })
    .resize({ width: 512, height: 512, fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .png({ compressionLevel: 9 })
    .toFile(out);
  return out;
}

/** Rasterize the repository's own architecture diagrams for embedding. */
async function rasterizeDiagrams() {
  const srcDir = path.join(REPO, 'docs', 'presentations', 'diagrams');
  if (!existsSync(srcDir)) return [];
  const files = (await readdir(srcDir)).filter((f) => f.endsWith('.svg'));
  const made = [];
  const manifest = {};
  for (const f of files) {
    const svg = await readFile(path.join(srcDir, f), 'utf8');
    const out = path.join(DIAGRAMS, f.replace(/\.svg$/, '.png'));
    try {
      await sharp(Buffer.from(svg), { density: 300 })
        .resize({ width: 2000, withoutEnlargement: false })
        .png({ compressionLevel: 9 })
        .toFile(out);
      const meta = await sharp(out).metadata();
      manifest[f.replace(/\.svg$/, '.png')] = { w: meta.width, h: meta.height };
      made.push(out);
    } catch (err) {
      console.warn(`  ! could not rasterize ${f}: ${err.message}`);
    }
  }
  // Aspect manifest: PPTX addImage stretches, so the layout needs the true ratio.
  await writeFile(path.join(DIAGRAMS, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
  return made;
}

export async function buildAssets({ force = false } = {}) {
  await ensureDirs();

  const jobs = [
    ['cover-bg.png', coverBackdropSvg()],
    ['cover-bg-light.png', coverBackdropLightSvg()],
    ['content-bg.png', contentBackdropSvg()],
    ['light-bg.png', lightBackdropSvg()],
    ['gradient-bar.png', gradientBarSvg()],
  ];

  const made = [];
  for (const [name, svg] of jobs) {
    const out = path.join(GEN, name);
    if (!force && existsSync(out)) {
      made.push(out);
      continue;
    }
    await writePng(svg, out, 1920);
    made.push(out);
  }

  const icon = await rasterizeBrandIcon();
  if (icon) made.push(icon);

  const diagrams = await rasterizeDiagrams();
  return { generated: made, diagrams };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const res = await buildAssets({ force: process.argv.includes('--force') });
  console.log(`generated ${res.generated.length} texture assets`);
  console.log(`rasterized ${res.diagrams.length} stack diagrams`);
  for (const f of res.diagrams) console.log(`  - ${path.relative(DECKS_DIR, f)}`);
}
