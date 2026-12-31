/**
 * Deck compiler.
 *
 * Takes a declarative deck definition (content file) and renders it to a real,
 * editable PPTX through the canon layout library.
 *
 * Usage: node build/compile.js <deck-name>
 */

import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import pptxgen from 'pptxgenjs';

import { THEMES, palette, GEO } from '../theme/tokens.js';
import { LAYOUTS } from '../theme/layouts.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const DECKS_DIR = path.resolve(__dirname, '..');
export const OUT_DIR = path.join(DECKS_DIR, 'output');

/**
 * Render one deck definition into a presentation instance.
 * Deck definition shape:
 *   { id, title, subject, footer, theme: 'dark'|'light'|'hybrid', slides: [ {layout, ...} ] }
 *
 * In the hybrid direction the covers, section dividers and closing slide use the
 * dark canon surface while the content slides use the light corporate surface.
 */
const DARK_SURFACE_LAYOUTS = ['cover', 'section', 'closing'];

export function renderDeck(def) {
  const theme = THEMES[def.theme ?? 'hybrid'];
  const pal = palette(theme);
  const pres = new pptxgen();

  pres.layout = 'LAYOUT_16x9';
  pres.author = def.author ?? 'GentleVanguard';
  pres.company = 'GentleVanguard';
  pres.title = def.title;
  pres.subject = def.subject ?? def.title;
  pres.revision = '1';

  const ctx = { footer: def.footer ?? def.title, section: '', page: 0, hero: def.hero ?? null };
  let page = 0;
  const surfaces = [];

  def.slides.forEach((slideDef) => {
    const layout = LAYOUTS[slideDef.layout];
    if (!layout) throw new Error(`Unknown layout "${slideDef.layout}" in deck "${def.id}"`);
    if (slideDef.layout !== 'cover' && slideDef.layout !== 'closing') page += 1;
    ctx.page = page;
    ctx.section = slideDef.section ?? ctx.section;
    // Per-slide variant overrides the deck-level direction.
    const slidePal = slideDef.variant
      ? palette(THEMES[slideDef.variant])
      : def.theme === 'hybrid'
        ? palette(THEMES[DARK_SURFACE_LAYOUTS.includes(slideDef.layout) ? 'dark' : 'light'])
        : pal;
    surfaces.push(slidePal.isDark ? 'dark' : 'light');
    layout(pres, theme, slidePal, slideDef, ctx);
  });

  return { pres, surfaces };
}

/** Compile a deck and write the PPTX. */
export async function compileDeck(def) {
  await mkdir(OUT_DIR, { recursive: true });
  const { pres, surfaces } = renderDeck(def);
  const file = path.join(OUT_DIR, `${def.id}.pptx`);
  await pres.writeFile({ fileName: file });
  return { file, slides: def.slides.length, surfaces };
}

/* ------------------------------------------------------------------ *
 * Element map sidecar (optional editing metadata)
 * ------------------------------------------------------------------ */
export async function writeElementMap(def, file, surfaces = []) {
  const map = {
    $schema: 'mavis.ppt_element_map.v1',
    deck: def.id,
    title: def.title,
    theme: def.theme ?? 'hybrid',
    source: 'docs/presentations/decks/content',
    slides: def.slides.map((s, i) => ({
      index: i + 1,
      layout: s.layout,
      // Surface of the slide, so QA tools (colour audit) know if an accent is
      // being used as text on a light background.
      surface: surfaces[i] ?? null,
      elements: Object.entries(s)
        .filter(([k]) => !['layout', 'section'].includes(k))
        .map(([k, v]) => ({
          elementId: `${s.layout}-${k}`,
          role: k,
          type: Array.isArray(v) ? 'list' : typeof v,
          text: typeof v === 'string' ? v : undefined,
          editable: true,
        })),
    })),
  };
  const out = file.replace(/\.pptx$/, '.mavis-ppt-map.json');
  await writeFile(out, JSON.stringify(map, null, 2), 'utf8');
  return out;
}

/* ------------------------------------------------------------------ *
 * CLI
 * ------------------------------------------------------------------ */
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const name = process.argv[2];
  if (!name) {
    console.error('usage: node build/compile.js <deck-name>');
    process.exit(1);
  }
  const mod = await import(pathToFileURL(path.join(DECKS_DIR, 'content', `${name}.js`)).href);
  const def = mod.default;
  const { file, slides, surfaces } = await compileDeck(def);
  await writeElementMap(def, file, surfaces);
  console.log(`compiled ${def.id}: ${slides} slides -> ${file}`);
}
