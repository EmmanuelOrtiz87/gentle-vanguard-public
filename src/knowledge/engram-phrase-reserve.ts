// Synthetic H. Both inverse actions share owner, date and object.
const subjects = [
  [
    'es',
    'iniciar',
    'detener',
    'la bomba de agua',
    '¿Podrías poner en marcha',
    'Necesito frenar',
    'arranca el bombeo',
    'para el bombeo',
  ],
  [
    'es',
    'añadir',
    'quitar',
    'la tarjeta del gimnasio',
    'Quisiera dar de alta',
    '¿Podrías dar de baja',
    'incorpora el pase deportivo',
    'retira el pase deportivo',
  ],
  [
    'en',
    'enable',
    'disable',
    'the porch lights',
    'I would like to turn on',
    'Please switch off',
    'light up the entrance',
    'darken the entrance',
  ],
  [
    'en',
    'approve',
    'reject',
    'the research grant',
    'Can you sign off on',
    'Please turn down',
    'back the research funding',
    'deny the research funding',
  ],
  [
    'pt',
    'iniciar',
    'parar',
    'a coleta de resíduos',
    'Seria possível dar início a',
    'Gostaria de dar fim a',
    'comece o recolhimento do lixo',
    'suspenda o recolhimento do lixo',
  ],
  [
    'pt',
    'incluir',
    'excluir',
    'a reserva no cadastro',
    'Gostaria de acrescentar',
    'Seria possível apagar',
    'registre a marcação',
    'retire a marcação',
  ],
] as const;
const frame = {
  es: ['Nunca', 'sin permiso', 'y'],
  en: ['Never', 'without consent', 'and'],
  pt: ['Nunca', 'sem permissão', 'e'],
};
const slot = ' @sol 2031-06-15';
export const phraseLocales = subjects.flatMap(([l]) => [l, l]);
export function phraseReserve() {
  const corpus = subjects.flatMap(([, a, b, obj]) => [a + ' ' + obj + slot, b + ' ' + obj + slot]);
  const observations = subjects.flatMap(([lang, a, b, obj, p, q, freeA, freeB], i) =>
    [a, b].flatMap((verb, j) => {
      const [negative, condition, and] = frame[lang];
      const text = (j ? q : p) + ' ' + obj;
      const row = (kind: string, query: string, positive = false) => ({
        id: ['H', lang, i, j, kind].join('-'),
        lang,
        kind,
        query,
        gold: positive ? 2 * i + j + 1 : null,
      });
      return [
        row('literal', verb + ' ' + obj + slot, true),
        row('phrase', text + slot, true),
        row('free', (j ? freeB : freeA) + slot, true),
        row('negated', negative + ' ' + text + slot),
        row('conditional', text + ' ' + condition + slot),
        row('other', text + ' @rio 2031-06-15'),
        row('date', text + ' @sol 2031-06-16'),
        row('compound', text + ' ' + and + ' ' + (j ? a : b) + slot),
        row('unknown', text + ' regional' + slot),
      ];
    }),
  );
  return { corpus, observations };
}
