/**
 * Cross-platform PDF export for the decks.
 *
 * Two backends, same output path:
 *   - PowerPoint COM (Windows): the fidelity reference. This is what the
 *     official PDF companions are rendered with.
 *   - LibreOffice headless (any OS): the portable fallback. It renders the
 *     slides correctly but with slightly different typography, so on Windows
 *     the COM backend is always preferred.
 *
 * Usage:
 *   node build/export-pdf.js --all
 *   node build/export-pdf.js --pptx output/gv-enterprise-es.pptx --out output/gv-enterprise-es.pdf
 */

import { existsSync, mkdirSync, statSync, renameSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DECKS = path.resolve(__dirname, '..');
const OUT = path.join(DECKS, 'output');

export const DECK_IDS = [
  'gv-negocio-leads-es',
  'gv-negocio-leads-en',
  'gv-enterprise-es',
  'gv-enterprise-en',
  'gv-tecnico-es',
  'gv-tecnico-en',
  'gv-theme-candidates',
  'gv-template-oficial',
];

const SOFFICE_CANDIDATES = [
  process.env.GV_SOFFICE_PATH,
  'C:/Program Files/LibreOffice/program/soffice.exe',
  'C:/Program Files (x86)/LibreOffice/program/soffice.exe',
  '/usr/bin/soffice',
  '/usr/local/bin/soffice',
  '/Applications/LibreOffice.app/Contents/MacOS/soffice',
].filter(Boolean);

function findSoffice() {
  if (process.platform === 'win32') {
    for (const candidate of SOFFICE_CANDIDATES) {
      if (candidate.includes('soffice.exe') && existsSync(candidate)) return candidate;
    }
  }
  const probe = spawnSync(process.platform === 'win32' ? 'where soffice' : 'which soffice', {
    encoding: 'utf8',
    shell: true,
    timeout: 20000,
  });
  if (probe.status === 0) {
    const found = (probe.stdout || '').split(/\r?\n/).map((s) => s.trim()).find(Boolean);
    if (found) return found;
  }
  for (const candidate of SOFFICE_CANDIDATES) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

/** PowerPoint COM through the existing PowerShell script. */
function exportWithCom(pptx, outPdf) {
  const script = path.join(__dirname, 'export-pdf.ps1');
  if (!existsSync(script)) return false;
  const res = spawnSync(
    'powershell -NoProfile -ExecutionPolicy Bypass -File "' +
      script +
      '" -Pptx "' +
      pptx +
      '" -OutPdf "' +
      outPdf +
      '"',
    { encoding: 'utf8', shell: true, timeout: 600000 },
  );
  if (res.status !== 0) {
    process.stderr.write(`[export-pdf] COM fallo: ${(res.stderr || res.stdout || '').trim()}\n`);
    return false;
  }
  return existsSync(outPdf);
}

/** LibreOffice headless: portable, slightly lower fidelity. */
function exportWithSoffice(pptx, outPdf, soffice) {
  const outDir = path.dirname(outPdf);
  mkdirSync(outDir, { recursive: true });
  const res = spawnSync(
    `"${soffice}" --headless --convert-to pdf --outdir "${outDir}" "${pptx}"`,
    { encoding: 'utf8', shell: true, timeout: 600000 },
  );
  const produced = path.join(outDir, `${path.basename(pptx, '.pptx')}.pdf`);
  if (!existsSync(produced)) {
    process.stderr.write(
      `[export-pdf] LibreOffice no produjo PDF: ${(res.stderr || res.stdout || '').trim()}\n`,
    );
    return false;
  }
  if (produced !== outPdf) {
    renameSync(produced, outPdf);
  }
  return true;
}

export function exportPdf(pptx, outPdf) {
  const absolutePptx = path.resolve(pptx);
  const absolutePdf = path.resolve(outPdf);
  if (!existsSync(absolutePptx)) {
    process.stderr.write(`[export-pdf] falta ${absolutePptx}\n`);
    return false;
  }

  if (process.platform === 'win32' && exportWithCom(absolutePptx, absolutePdf)) {
    const kb = Math.round(statSync(absolutePdf).size / 1024);
    console.log(`PDF ${absolutePdf} (${kb} KB, PowerPoint COM)`);
    return true;
  }

  const soffice = findSoffice();
  if (soffice && exportWithSoffice(absolutePptx, absolutePdf, soffice)) {
    const kb = Math.round(statSync(absolutePdf).size / 1024);
    console.log(`PDF ${absolutePdf} (${kb} KB, LibreOffice)`);
    return true;
  }

  process.stderr.write(`[export-pdf] sin backend de PDF disponible para ${absolutePptx}\n`);
  return false;
}

function main() {
  const args = process.argv.slice(2);
  const all = args.includes('--all');
  const pptxIdx = args.indexOf('--pptx');
  const outIdx = args.indexOf('--out');

  let targets = [];
  if (all) {
    targets = DECK_IDS.map((id) => ({
      pptx: path.join(OUT, `${id}.pptx`),
      pdf: path.join(OUT, `${id}.pdf`),
    }));
  } else if (pptxIdx >= 0) {
    const pptx = path.resolve(args[pptxIdx + 1] || '');
    const pdf = outIdx >= 0 ? path.resolve(args[outIdx + 1]) : pptx.replace(/\.pptx$/, '.pdf');
    targets = [{ pptx, pdf }];
  } else {
    console.error('usage: node build/export-pdf.js --all | --pptx <file> [--out <file>]');
    process.exit(2);
  }

  let failed = 0;
  for (const target of targets) {
    if (!existsSync(target.pptx)) {
      console.log(`SKIP missing ${target.pptx}`);
      continue;
    }
    if (!exportPdf(target.pptx, target.pdf)) failed++;
  }
  if (failed) process.exit(1);
}

if (process.argv[1] && process.argv[1].endsWith('export-pdf.js')) {
  main();
}
