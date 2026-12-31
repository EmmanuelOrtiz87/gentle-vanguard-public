/**
 * Export every deck (and the official template) to PDF, cross-platform.
 *
 * Usage: node build/export-all-pdf.js
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { exportPdf, DECK_IDS } from './export-pdf.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.resolve(__dirname, '..', 'output');

let failed = 0;
for (const id of DECK_IDS) {
  const pptx = path.join(OUT, `${id}.pptx`);
  const pdf = path.join(OUT, `${id}.pdf`);
  if (!exportPdf(pptx, pdf)) failed++;
}
if (failed) {
  console.error(`[export-all-pdf] ${failed} export(s) fallaron`);
  process.exit(1);
}
