/** Counterfactual reserve. For each event three cells of the same two-by-two grid exist. */
const events = [
  [
    'es',
    'Enviar el plano del edificio',
    '¿Puedo mandar el plano del edificio?',
    'Compartir el dibujo de la construcción',
    'Archivar el plano del edificio',
    'No',
  ],
  [
    'en',
    'Open the museum exhibition',
    'How can I launch the museum exhibition?',
    'Start the gallery show',
    'Close the museum exhibition',
    'Do not',
  ],
  [
    'pt',
    'Renovar a assinatura da revista',
    'Como prolongar a assinatura da revista?',
    'Estender o contrato editorial',
    'Cancelar a assinatura da revista',
    'Não',
  ],
  [
    'en',
    'Install the garden sprinkler',
    'Please fit the garden sprinkler',
    'Set up outdoor irrigation',
    'Remove the garden sprinkler',
    'Do not',
  ],
  [
    'pt',
    'Importar a tabela de preços',
    'Preciso carregar a tabela de preços',
    'Trazer a lista de valores',
    'Exportar a tabela de preços',
    'Não',
  ],
  [
    'es',
    'Iniciar la grabación del concierto',
    'Quiero empezar la grabación del concierto',
    'Comenzar a registrar el recital',
    'Detener la grabación del concierto',
    'No',
  ],
] as const;

export function contrast() {
  const slots = ['@leo 2028-04-12', '@mia 2028-04-12', '@leo 2028-04-13'];
  const corpus = slots.flatMap((s) => events.map(([, title]) => title + ' ' + s));
  const observations = events.flatMap(([lang, title, near, distant, other, negative], index) => {
    const row = (kind: string, query: string, cell?: number) => ({
      id: [lang, index, kind, cell ?? 'x'].join('-'),
      lang,
      kind,
      query,
      gold: cell === undefined ? null : cell * events.length + index + 1,
    });
    return [
      ...slots.flatMap((slot, cell) => [
        row('literal', title + ' ' + slot, cell),
        row('question', near + ' ' + slot, cell),
        row('distant', distant + ' ' + slot, cell),
      ]),
      row('negation', negative + ' ' + title + ' ' + slots[0]),
      row('recipient', title + ' @nia 2028-04-12'),
      row('date', title + ' @leo 2028-04-14'),
      row('crossed', title + ' @mia 2028-04-13'),
      row('ambiguous', title + ' @leo'),
      row('ambiguousDate', title + ' 2028-04-12'),
      row('otherAction', other + ' ' + slots[0]),
    ];
  });
  return { corpus, observations };
}

const pilotPairs = [
  ['es', 'encender', 'apagar', 'las luces del escenario', 'activar', 'desactivar', 'reparar'],
  ['pt', 'aumentar', 'reduzir', 'o volume da televisão', 'elevar', 'diminuir', 'medir'],
  ['en', 'raise', 'lower', 'the warehouse shutters', 'lift', 'drop', 'inspect'],
  ['pt', 'conectar', 'desconectar', 'o cabo da impressora', 'ligar', 'desligar', 'substituir'],
  ['en', 'enable', 'disable', 'the weather alerts', 'activate', 'deactivate', 'customize'],
  ['es', 'abrir', 'cerrar', 'las ventanas del dormitorio', 'destrabar', 'clausurar', 'lavar'],
  ['en', 'start', 'stop', 'the kitchen timer', 'begin', 'halt', 'reset'],
  [
    'es',
    'bloquear',
    'desbloquear',
    'el acceso al gimnasio',
    'suspender',
    'restablecer',
    'registrar',
  ],
  ['pt', 'adicionar', 'retirar', 'a etiqueta da embalagem', 'colocar', 'remover', 'fotografar'],
] as const;
const finalPairs = [
  ['es', 'subir', 'bajar', 'las persianas del estudio', 'elevar', 'descender', 'pintar'],
  ['pt', 'iniciar', 'pausar', 'a reprodução do vídeo', 'começar', 'suspender', 'editar'],
  ['en', 'accept', 'decline', 'the festival invitation', 'approve', 'refuse', 'forward'],
  ['pt', 'ampliar', 'diminuir', 'o tamanho da fonte', 'aumentar', 'reduzir', 'definir'],
  ['en', 'attach', 'remove', 'the message appendix', 'add', 'detach', 'rename'],
  ['es', 'llenar', 'vaciar', 'el tanque de combustible', 'cargar', 'drenar', 'revisar'],
  ['en', 'lock', 'release', 'the bicycle brake', 'engage', 'disengage', 'replace'],
  ['es', 'admitir', 'expulsar', 'al visitante del recinto', 'aceptar', 'echar', 'identificar'],
  ['pt', 'salvar', 'descartar', 'as alterações do projeto', 'guardar', 'abandonar', 'verificar'],
] as const;
const phrasing = {
  es: ['¿Podría', 'No', 'y'],
  en: ['Could I', 'Do not', 'and'],
  pt: ['Posso', 'Não', 'e'],
};
export function actions() {
  return buildActions(finalPairs);
}
export function pilot() {
  return buildActions(pilotPairs);
}
function buildActions(pairs: typeof pilotPairs | typeof finalPairs) {
  const slot = ' @ravi 2028-09-18';
  const corpus = pairs.flatMap(([, left, right, obj]) => [
    left + ' ' + obj + slot,
    right + ' ' + obj + slot,
  ]);
  const observations = pairs.flatMap(([lang, left, right, obj, synL, synR, unseen], i) => {
    const [prefix, negation, join] = phrasing[lang];
    const row = (kind: string, query: string, offset?: number) => ({
      id: [lang, i, kind, offset ?? 'x'].join('-'),
      lang,
      kind,
      query,
      gold: offset === undefined ? null : 2 * i + offset + 1,
    });
    return [
      ...[left, right].flatMap((verb, j) => [
        row('literal', corpus[2 * i + j], j),
        row('question', prefix + ' ' + verb + ' ' + obj + '?' + slot, j),
        row('synonym', prefix + ' ' + (j ? synR : synL) + ' ' + obj + '?' + slot, j),
        row('negation' + j, negation + ' ' + corpus[2 * i + j]),
        row('recipient' + j, verb + ' ' + obj + ' @ruth 2028-09-18'),
      ]),
      row('otherAction', unseen + ' ' + obj + slot),
      row('ambiguous', obj + slot),
      row('compound', left + ' ' + join + ' ' + right + ' ' + obj + slot),
    ];
  });
  return { corpus, observations };
}
