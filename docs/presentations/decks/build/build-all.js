/**
 * Build every deck in content/ and write the PPTX plus the element-map sidecar.
 *
 * Usage: node build/build-all.js
 */

import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { compileDeck, writeElementMap, DECKS_DIR, OUT_DIR } from './compile.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CONTENT = path.join(DECKS_DIR, 'content');

const files = (await readdir(CONTENT)).filter((f) => f.endsWith('.js')).sort();

let built = 0;
for (const file of files) {
  const full = path.join(CONTENT, file);
  const def = (await import(pathToFileURL(full).href)).default;
  if (!def || !Array.isArray(def.slides)) continue;
  const { file: out, slides, surfaces } = await compileDeck(def);
  await writeElementMap(def, out, surfaces);
  console.log(`built ${def.id.padEnd(24)} ${String(slides).padStart(2)} slides -> ${path.relative(DECKS_DIR, out)}`);
  built++;
}

console.log(`\n${built} deck(s) built into ${OUT_DIR}`);
