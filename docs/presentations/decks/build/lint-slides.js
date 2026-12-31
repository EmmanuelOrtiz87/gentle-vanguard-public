/**
 * Content linter for the deck canon.
 *
 * Catches the failure modes that are invisible in code review but obvious in
 * a room full of executives:
 *   1. smart quotes / full-width punctuation that break the Node parser
 *   2. stray non-Latin characters left in Spanish copy
 *   3. Spanish copy written without accents
 *   4. icons or diagrams referenced by a slide that do not exist
 *   5. unknown layout names
 *
 * Usage: node build/lint-slides.js
 */

import { readdir, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { ICONS } from '../theme/icons.js';
import { LAYOUTS } from '../theme/layouts.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DECKS = path.resolve(__dirname, '..');
const CONTENT = path.join(DECKS, 'content');
const DIAGRAMS = path.join(DECKS, 'assets', 'diagrams');

const BAD_PUNCT = /[\u201c\u201d\u2018\u2019\u3001\u3002\uff0c\uff1b\uff1a\uff01\uff1f\uff08\uff09\u2014\u2013\u2026\u00a0]/g;
const NON_LATIN = /[\u0400-\u04ff\u0600-\u06ff\u3040-\u30ff\u4e00-\u9fff\uac00-\ud7af]/g;

/**
 * Words that must carry diacritics in the Spanish decks.
 * Only unambiguous Spanish prose: words that are also English tech terms
 * (decision, version, area, policy) are excluded because their correct form
 * depends on context, and a false positive is worse than a missed one.
 *
 * Note on plurals: -cion words drop the written accent in the plural
 * (automatizacion -> automatizaciones), and so do sesion -> sesiones and
 * version -> versiones. Only forms that RETAIN the accent (areas, publicas,
 * tecnicas) are listed explicitly.
 */
const MUST_ACCENT = [
  'codigo', 'codigos', 'produccion', 'sesion', 'integracion', 'documentacion',
  'capacitacion', 'evolucion', 'operacion', 'diagnostico', 'automatizacion', 'informacion',
  'configuracion', 'migracion', 'analisis', 'validacion', 'adopcion', 'auditoria',
  'instalacion', 'organizacion', 'diseno', 'ejecucion', 'definicion', 'version',
  'tecnico', 'automatico', 'especifico', 'unico', 'ultimo', 'numero', 'proposito',
  'practica', 'publico', 'publicas', 'estandar', 'ambito', 'critico', 'politica', 'politicas',
  'area', 'areas', 'revision', 'navegacion', 'atencion', 'gestion', 'verificacion',
  'aplicacion', 'actualizacion', 'generacion', 'logica', 'etica', 'practicas', 'tecnicas',
  'ejecucion', 'excepcion', 'tambien', 'despues', 'ademas', 'aqui', 'asi',
  // 'solo' is intentionally absent: RAE dropped the accent on the adverb.
];

const errors = [];
const warnings = [];

function scanText(where, text, { accents = true } = {}) {
  const bad = text.match(BAD_PUNCT);
  if (bad) errors.push(`${where}: smart/full-width punctuation ${JSON.stringify([...new Set(bad)])}`);
  const nonLatin = text.match(NON_LATIN);
  if (nonLatin) errors.push(`${where}: non-Latin characters ${JSON.stringify([...new Set(nonLatin)])}`);
  if (!accents) return;
  for (const word of MUST_ACCENT) {
    // Bare word only: no plural inference, so -cion plurals are not flagged.
    const re = new RegExp(`(^|[\\s"'(\\[{,;:])${word}([\\s"')\\]},.;:!?]|$)`, 'g');
    const hit = text.match(re);
    if (hit) errors.push(`${where}: missing accent -> "${word}"`);
  }
}

function walk(value, where, visit) {
  if (typeof value === 'string') visit(value);
  else if (Array.isArray(value)) value.forEach((v, i) => walk(v, `${where}[${i}]`, visit));
  else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) walk(v, `${where}.${k}`, visit);
  }
}

const files = (await readdir(CONTENT)).filter((f) => f.endsWith('.js'));

for (const file of files) {
  const full = path.join(CONTENT, file);
  const src = await readFile(full, 'utf8');
  const def = (await import(pathToFileURL(full).href)).default;
  // Accent rules apply to Spanish decks only; English copy is accent-free by design.
  const isEs = /\.es\.js$/.test(file);

  if (!def || !Array.isArray(def.slides)) {
    errors.push(`${file}: no default export with a slides array`);
    continue;
  }

  def.slides.forEach((slide, i) => {
    const where = `${file} slide ${i + 1} (${slide.layout})`;
    if (!LAYOUTS[slide.layout]) {
      errors.push(`${where}: unknown layout "${slide.layout}"`);
      return;
    }
    walk(slide, where, (text) => scanText(where, text, { accents: isEs }));

    // Icon references must exist in the canonical icon set.
    const iconRefs = [];
    if (slide.items) {
      for (const it of slide.items) {
        if (it?.icon) iconRefs.push(it.icon);
        if (it?.left?.icon) iconRefs.push(it.left.icon);
        if (it?.right?.icon) iconRefs.push(it.right.icon);
      }
    }
    if (slide.left?.icon) iconRefs.push(slide.left.icon);
    if (slide.right?.icon) iconRefs.push(slide.right.icon);
    for (const icon of iconRefs) {
      if (!ICONS[icon]) errors.push(`${where}: unknown icon "${icon}"`);
    }

    // Diagram references must exist as rasterized assets.
    if (slide.image) {
      const p = path.join(DIAGRAMS, slide.image);
      if (!existsSyncSafe(p)) errors.push(`${where}: missing diagram asset "${slide.image}"`);
    }
  });

  // Source-level scan catches stray characters in comments too.
  scanText(`${file} (source)`, src, { accents: isEs });
}

function existsSyncSafe(p) {
  return existsSync(p);
}

if (warnings.length) {
  console.log('WARNINGS');
  for (const w of warnings) console.log('  ! ' + w);
}
if (errors.length) {
  console.log(`LINT FAILED - ${errors.length} problem(s)`);
  for (const e of errors) console.log('  x ' + e);
  process.exit(1);
}
console.log(`Lint passed: ${files.length} deck file(s), no issues.`);
