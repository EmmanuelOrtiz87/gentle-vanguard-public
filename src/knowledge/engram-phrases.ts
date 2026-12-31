/** Lab only. Rewrite just the initial request. Preserve object, negation and metadata. */
import { localizedAction } from './engram-action.js';
const phrases = {
  es: [
    ['me gustaría que pudieras', ''],
    ['podrías', ''],
    ['quisiera', ''],
    ['necesito', ''],
    ['puedes', ''],
    ['dar paso a', 'permitir'],
    ['impedir', 'prohibir'],
    ['incorporar', 'añadir'],
    ['suprimir', 'quitar'],
    ['borrar', 'quitar'],
    ['poner en marcha', 'iniciar'],
    ['frenar', 'detener'],
    ['dar de alta', 'añadir'],
    ['dar de baja', 'quitar'],
  ],
  en: [
    ['would you mind', ''],
    ['i would like to', ''],
    ['could you', ''],
    ['please', ''],
    ['can you', ''],
    ['switch on', 'enable'],
    ['switch off', 'disable'],
    ['turn on', 'enable'],
    ['push up', 'raise'],
    ['bring down', 'lower'],
    ['sign off on', 'approve'],
    ['turn down', 'reject'],
    ['fire up', 'start'],
    ['shut down', 'stop'],
    ['put in', 'add'],
    ['erase', 'delete'],
    ['greenlight', 'approve'],
    ['refuse', 'reject'],
  ],
  pt: [
    ['seria possível', ''],
    ['gostaria de', ''],
    ['por favor pode', ''],
    ['pode', ''],
    ['dar início a', 'iniciar'],
    ['cessar', 'parar'],
    ['acrescentar', 'incluir'],
    ['tirar', 'retirar'],
    ['apagar', 'excluir'],
    ['liberar', 'permitir'],
    ['impedir', 'proibir'],
    ['ampliar', 'aumentar'],
    ['atenuar', 'reduzir'],
    ['dar fim a', 'parar'],
  ],
} as const;
export function phraseAction(query: string, lang: string, docs: string[], locales: string[]) {
  if (lang !== 'es' && lang !== 'pt' && lang !== 'en') return [];
  const original = localizedAction(query, lang, docs, locales);
  if (original.length) return original;
  let q = query.trim().normalize('NFC').toLowerCase().replace(/^¿/u, '').replace(/\s+/gu, ' ');
  for (const prefix of [true, false]) {
    for (const [from, to] of phrases[lang]) {
      if ((to === '') !== prefix || !q.startsWith(from + ' ')) continue;
      q = (to ? to + ' ' : '') + q.slice(from.length + 1);
      break;
    }
  }
  return localizedAction(q, lang, docs, locales);
}
