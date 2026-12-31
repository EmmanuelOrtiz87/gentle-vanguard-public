/**
 * Generate the official cover artwork with the stack's image generator and
 * compose it for the decks.
 *
 * Step 1 (non-deterministic): AI image per hero key, through the stack CLI
 * (src/cli/image-gen.ts). That CLI talks to the connected image app when there
 * are no API keys, and falls back to DALL-E / SVG otherwise.
 * Step 2 (deterministic): build/hero-assets.js crops to the slide ratio and
 * bakes the navy scrim.
 *
 * Usage:
 *   node build/hero-generate.js            # all heroes
 *   node build/hero-generate.js negocio    # one hero
 */

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

import { buildHeroAssets, DECKS_DIR } from './hero-assets.js';

const REPO = path.resolve(DECKS_DIR, '..', '..', '..');
const IMAGE_GEN = path.join(REPO, 'src', 'cli', 'image-gen.ts');
const SPEC = path.join(DECKS_DIR, 'content', 'heroes.json');

const only = process.argv.slice(2).filter((a) => !a.startsWith('-'));

function generateHero(key, spec) {
  const out = path.join('docs', 'presentations', 'decks', 'assets', 'generated', `hero-${key}`);
  console.log(`\n[hero-generate] ${key}: generando arte...`);
  const res = spawnSync(
    process.execPath,
    [
      '--import',
      'tsx',
      IMAGE_GEN,
      spec.prompt,
      '--provider',
      'auto',
      '--aspect',
      spec.aspect ?? '16:9',
      '--resolution',
      spec.resolution ?? '2K',
      '--output',
      out,
      '--json',
    ],
    { cwd: REPO, encoding: 'utf8', timeout: 900000 },
  );
  if (res.status !== 0) {
    console.error(`[hero-generate] ${key}: fallo la generacion`);
    console.error(res.stderr || res.stdout || '');
    return false;
  }
  const jsonLine = (res.stdout || '').trim().split('\n').filter(Boolean).pop() ?? '{}';
  try {
    const info = JSON.parse(jsonLine);
    console.log(`[hero-generate] ${key}: ${info.path} (${Math.round((info.size ?? 0) / 1024)} KB)`);
  } catch {
    console.log(`[hero-generate] ${key}: generado`);
  }
  return true;
}

const spec = JSON.parse(readFileSync(SPEC, 'utf8'));
const heroes = spec.heroes ?? {};
const keys = only.length ? only : Object.keys(heroes);

let failed = 0;
for (const key of keys) {
  if (!heroes[key]) {
    console.error(`[hero-generate] clave desconocida: ${key}`);
    failed++;
    continue;
  }
  if (!generateHero(key, heroes[key])) failed++;
}

console.log('\n[hero-generate] componiendo (crop 16:9 + velo navy)...');
const composed = await buildHeroAssets();

if (failed) {
  console.error(`[hero-generate] ${failed} hero(s) fallaron`);
  process.exit(1);
}
console.log(`[hero-generate] listo: ${composed.length} portada(s) compuesta(s)`);
