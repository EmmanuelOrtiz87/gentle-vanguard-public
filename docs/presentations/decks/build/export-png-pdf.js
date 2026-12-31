/**
 * export-png-pdf.js — PDF a partir de los PNG de preview.
 *
 * POR QUE EXISTE (2026-11-02)
 * El export oficial de PDF usa PowerPoint COM (Windows) o LibreOffice (cualquier
 * OS). El export de PNG, en cambio, tambien depende de PowerPoint: en Linux no
 * hay PNGs, y por lo tanto no hay PDF. Este script cierra ese hueco:
 * arma el PDF a partir de los PNG ya renderizados, en cualquier sistema.
 *
 * Tambien sirve para el caso contrario: cuando el PNG ya existe (render
 * fidelidad maxima) y se quiere un PDF de distribucion sin volver a pasar por
 * la suite de ofimatica.
 *
 * QUE USA
 *   - sharp (ya es dependencia del paquete de decks) para convertir cada PNG a
 *     JPEG: un PDF con imagenes DCTDecode se arma en bytes, sin librerias
 *     nativas ni binarios externos.
 *   - Un escritor de PDF propio y minimo (xref, catalog, pages, page, xobject
 *     de imagen). Sin dependencias extra.
 *
 * USO
 *   node build/export-png-pdf.js --all
 *   node build/export-png-pdf.js --deck gv-negocio-leads-es [--out salida.pdf]
 */

import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import sharp from 'sharp';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DECKS = path.resolve(__dirname, '..');
const OUT = path.join(DECKS, 'output');
const PREVIEW = path.join(OUT, 'preview');

/** Deck ids que tienen preview exportado. */
export const DECK_IDS = [
  'gv-negocio-leads-es',
  'gv-negocio-leads-en',
  'gv-enterprise-es',
  'gv-enterprise-en',
  'gv-tecnico-es',
  'gv-tecnico-en',
  'gv-template-oficial',
  'gv-theme-candidates',
];

/** 16:9 de 10 x 5.625 pulgadas = 720 x 405 puntos. */
const PAGE_W = 720;
const PAGE_H = 405;

/**
 * Ordena los PNG por numero de diapositiva.
 *
 * PowerPoint exporta como `Diapositiva1.PNG`, `Diapositiva10.PNG`... El orden
 * alfabetico pone la 10 antes que la 2 y produce un PDF con las slides
 * descolocadas: un bug silencioso, porque el PDF "se abre bien".
 */
export function sortPreviewFiles(files) {
  return files.slice().sort((a, b) => {
    const num = (name) => {
      const m = /(\d+)/.exec(path.basename(name));
      return m ? Number(m[1]) : Number.MAX_SAFE_INTEGER;
    };
    const byNum = num(a) - num(b);
    if (byNum !== 0) return byNum;
    return path.basename(a).localeCompare(path.basename(b));
  });
}

/** PNGs de un deck, ordenados. */
export function previewFiles(deckId) {
  const dir = path.join(PREVIEW, deckId);
  if (!existsSync(dir)) return [];
  const files = readdirSync(dir)
    .filter((f) => /\.(png|jpg|jpeg)$/i.test(f))
    .map((f) => path.join(dir, f));
  return sortPreviewFiles(files);
}

/**
 * Escribe un PDF de una pagina por imagen.
 *
 * Implementa lo justo del formato: un unico objeto por imagen (DCTDecode),
 * una pagina por objeto, un catalogo y un arbol de paginas, y el xref con los
 * offsets reales de cada objeto.
 */
export function buildPdf(images, pageWidth = PAGE_W, pageHeight = PAGE_H) {
  const chunks = [];
  const offsets = [];
  let length = 0;

  const push = (buf) => {
    const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf, 'binary');
    chunks.push(b);
    length += b.length;
  };
  const startObject = () => {
    offsets.push(length);
  };

  push('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');

  // 1 = Catalog, 2 = Pages. Despues: por cada pagina, [page, contents, image].
  const pageObjNums = images.map((_, i) => 3 + i * 3);
  const kids = pageObjNums.map((n) => `${n} 0 R`).join(' ');

  startObject();
  push('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');

  startObject();
  push(`2 0 obj\n<< /Type /Pages /Kids [${kids}] /Count ${images.length} >>\nendobj\n`);

  images.forEach((img, i) => {
    const pageNum = 3 + i * 3;
    const contentNum = pageNum + 1;
    const imageNum = pageNum + 2;

    startObject();
    push(
      `${pageNum} 0 obj\n<< /Type /Page /Parent 2 0 R ` +
        `/MediaBox [0 0 ${pageWidth} ${pageHeight}] ` +
        `/Resources << /XObject << /Im0 ${imageNum} 0 R >> >> ` +
        `/Contents ${contentNum} 0 R >>\nendobj\n`,
    );

    const content = `q\n${pageWidth} 0 0 ${pageHeight} 0 0 cm\n/Im0 Do\nQ\n`;
    startObject();
    push(
      `${contentNum} 0 obj\n<< /Length ${content.length} >>\nstream\n${content}endstream\nendobj\n`,
    );

    startObject();
    push(
      `${imageNum} 0 obj\n<< /Type /XObject /Subtype /Image ` +
        `/Width ${img.width} /Height ${img.height} ` +
        `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode ` +
        `/Length ${img.data.length} >>\nstream\n`,
    );
    push(img.data);
    push('\nendstream\nendobj\n');
  });

  const xrefStart = length;
  const total = offsets.length + 1;
  let xref = `xref\n0 ${total}\n0000000000 65535 f \n`;
  for (const off of offsets) xref += `${String(off).padStart(10, '0')} 00000 n \n`;
  xref += `trailer\n<< /Size ${total} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
  push(xref);

  return Buffer.concat(chunks);
}

/** Convierte un PNG a JPEG y devuelve los bytes + dimensiones. */
export async function toJpeg(file, quality = 88) {
  const { data, info } = await sharp(file)
    .flatten({ background: '#0B1020' })
    .jpeg({ quality, chromaSubsampling: '4:4:4' })
    .toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}

/** Construye el PDF de un deck a partir de sus PNG de preview. */
export async function pdfFromPreview(deckId, outPdf) {
  const files = previewFiles(deckId);
  if (!files.length) return null;

  const images = [];
  for (const file of files) images.push(await toJpeg(file));

  const buf = buildPdf(images);
  mkdirSync(path.dirname(outPdf), { recursive: true });
  writeFileSync(outPdf, buf);
  return { slides: images.length, bytes: buf.length };
}

async function main() {
  const args = process.argv.slice(2);
  const all = args.includes('--all');
  const deckIdx = args.indexOf('--deck');
  const outIdx = args.indexOf('--out');

  const deckIds = all
    ? DECK_IDS
    : deckIdx >= 0 && args[deckIdx + 1]
      ? [args[deckIdx + 1]]
      : null;

  if (!deckIds) {
    console.error('usage: node build/export-png-pdf.js --all | --deck <id> [--out <file>]');
    process.exit(2);
  }

  let failed = 0;
  for (const id of deckIds) {
    const out = outIdx >= 0 && deckIds.length === 1 ? path.resolve(args[outIdx + 1]) : path.join(OUT, `${id}.pdf`);
    const result = await pdfFromPreview(id, out);
    if (!result) {
      console.log(`SKIP ${id} (sin PNG de preview en ${path.join(PREVIEW, id)})`);
      failed++;
      continue;
    }
    const kb = Math.round(result.bytes / 1024);
    console.log(`PDF ${out} (${result.slides} slides, ${kb} KB, desde PNG)`);
  }
  if (failed) process.exit(1);
}

if (process.argv[1] && process.argv[1].endsWith('export-png-pdf.js')) {
  main();
}
