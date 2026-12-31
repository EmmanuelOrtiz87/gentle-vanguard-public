/**
 * One-off: apply Spanish diacritics to the ES deck content files.
 * Uses Unicode escapes so the target spelling is unambiguous in source.
 */

import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CONTENT = path.resolve(__dirname, '..', 'content');

const MAP = {
  'tecnico': 't\u00e9cnico',
  'tecnicos': 't\u00e9cnicos',
  'sesion': 'sesi\u00f3n',
  'sesiones': 'sesi\u00f3nes',
  'areas': '\u00e1reas',
  'documentacion': 'documentaci\u00f3n',
  'Documentacion': 'Documentaci\u00f3n',
  'operacion': 'operaci\u00f3n',
  'Recomendacion': 'Recomendaci\u00f3n',
  'integracion': 'integraci\u00f3n',
  'publico': 'p\u00fablico',
  'automatica': 'autom\u00e1tica',
  'destruccion': 'destrucci\u00f3n',
  'confirmacion': 'confirmaci\u00f3n',
  'explicita': 'expl\u00edcita',
  'logica': 'l\u00f3gica',
  'solucion': 'soluci\u00f3n',
  'revision': 'revisi\u00f3n',
  'adopcion': 'adopci\u00f3n',
  'auditoria': 'auditor\u00eda',
  'area': '\u00e1rea',
  'version': 'versi\u00f3n',
  'codigo': 'c\u00f3digo',
  'produccion': 'producci\u00f3n',
  'diseno': 'dise\u00f1o',
  'configuracion': 'configuraci\u00f3n',
  'migracion': 'migraci\u00f3n',
  'validacion': 'validaci\u00f3n',
  'definicion': 'definici\u00f3n',
  'critico': 'cr\u00edtico',
  'politica': 'pol\u00edtica',
  'politicas': 'pol\u00edticas',
  'analisis': 'an\u00e1lisis',
  'atencion': 'atenci\u00f3n',
  'gestion': 'gesti\u00f3n',
  'verificacion': 'verificaci\u00f3n',
  'aplicacion': 'aplicaci\u00f3n',
  'actualizacion': 'actualizaci\u00f3n',
  'generacion': 'generaci\u00f3n',
  'organizacion': 'organizaci\u00f3n',
  'navegacion': 'navegaci\u00f3n',
  'instalacion': 'instalaci\u00f3n',
  'capacitacion': 'capacitaci\u00f3n',
  'evolucion': 'evoluci\u00f3n',
  'diagnostico': 'diagn\u00f3stico',
  'automatizacion': 'automatizaci\u00f3n',
  'informacion': 'informaci\u00f3n',
  'ejecucion': 'ejecuci\u00f3n',
  'especifico': 'espec\u00edfico',
  'proposito': 'prop\u00f3sito',
  'estandar': 'est\u00e1ndar',
  'ambito': '\u00e1mbito',
  'numero': 'n\u00famero',
  'unico': '\u00fanico',
  'ultimo': '\u00faltimo',
  'practica': 'pr\u00e1ctica',
  'practicas': 'pr\u00e1cticas',
  'tecnicas': 't\u00e9cnicas',
  'publicas': 'p\u00fablicas',
  'modulos': 'm\u00f3dulos',
  'descripcion': 'descripci\u00f3n',
  'decisiones': 'decisiones',
  'criticidad': 'criticalidad',
  'criticidad': 'criticalidad',
  'tambien': 'tambi\u00e9n',
  'despues': 'despu\u00e9s',
  'ademas': 'adem\u00e1s',
  'aqui': 'aqu\u00ed',
  'asi': 'as\u00ed',
  'optin': 'opt-in',
};

const files = process.argv.slice(2);
for (const file of files) {
  const full = path.join(CONTENT, file);
  let src = await readFile(full, 'utf8');
  let changed = 0;
  for (const [from, to] of Object.entries(MAP)) {
    const re = new RegExp(`(?<![\\w\u00C0-\u024F])${from}(?![\\w\u00C0-\u024F])`, 'gi');
    const before = src;
    src = src.replace(re, (m) => {
      changed++;
      // Preserve the original casing style of the first letter.
      if (m[0] === m[0].toUpperCase() && m[0] !== m[0].toLowerCase()) {
        return to[0].toUpperCase() + to.slice(1);
      }
      return to;
    });
    if (before === src) continue;
  }
  await writeFile(full, src, 'utf8');
  console.log(`${file}: ${changed} replacement(s)`);
}
