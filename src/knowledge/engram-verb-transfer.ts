/** Synthetic transfer cases separate from H and Q–W. Never used by live recall. */
import { pathToFileURL } from 'node:url';
import { scoreVerbSet } from './engram-verb-lab.js';

// language, indexed text, alternate wording, free paraphrase, related but different intent
const rows = [
  [
    'es',
    'cancelar la inspección del faro',
    'anular la inspección del faro',
    'suspender la revisión del faro',
    'confirmar la inspección del faro',
  ],
  [
    'es',
    'solicitar el padrón del coro',
    'pedir el padrón del coro',
    'conseguir la lista de coristas',
    'devolver el padrón del coro',
  ],
  [
    'es',
    'enviar el plano del vivero',
    'mandar el plano del vivero',
    'hacer llegar el croquis del invernadero',
    'enviar el plano del vivero norte',
  ],
  [
    'es',
    'encender la baliza lunar',
    'prendé la baliza lunar',
    'activar la señal de la luna',
    'apagar la baliza lunar',
  ],
  [
    'en',
    'approve the glacier survey',
    'sign off on the glacier survey',
    'authorize the ice field study',
    'reject the glacier survey',
  ],
  [
    'en',
    'reserve the ceramic kiln',
    'book the ceramic kiln',
    'secure the pottery oven',
    'reserve the ceramic kiln room',
  ],
  [
    'en',
    'postpone the orchid census',
    'put off the orchid census',
    'delay the orchid count',
    'start the orchid census',
  ],
  [
    'en',
    'turn off the pier lights',
    'switch off the pier lights',
    'extinguish the lamps on the pier',
    'turn on the pier lights',
  ],
  [
    'pt',
    'incluir a licença no sistema',
    'Gostaria de acrescentar a licença no sistema',
    'registre a autorização no sistema',
    'incluir a licença no arquivo',
  ],
  [
    'pt',
    'excluir a minuta no arquivo',
    'Seria possível apagar a minuta no arquivo',
    'remova o rascunho no arquivo',
    'excluir a minuta no cadastro',
  ],
  [
    'pt',
    'comprar a lente do telescópio',
    'adquirir a lente do telescópio',
    'obter a objetiva do telescópio',
    'comprar a lente do microscópio',
  ],
  [
    'pt',
    'fechar a janela da estufa',
    'feche a janela da estufa',
    'cerrar a abertura da estufa',
    'abrir a janela da estufa',
  ],
] as const;
const prefixes = {
  es: ['no ', 'si llueve '],
  en: ['do not ', 'if it rains '],
  pt: ['não ', 'se chover '],
};
const slot = ' @iris 2033-08-19';
export function transferCases() {
  const labels = rows.map(([lang]) => lang);
  const corpus = rows.map(([, doc]) => doc + slot);
  const observations = rows.flatMap(([lang, , alt, free, other], i) => {
    const [no, condition] = prefixes[lang];
    return [
      ...[alt, free].map((text) => ({ lang, query: text + slot, gold: i + 1 })),
      ...[
        other + slot,
        no + alt + slot,
        condition + alt + slot,
        alt + ' @jade 2033-08-19',
        alt + ' @iris 2033-08-20',
      ].map((query) => ({ lang, query, gold: null })),
    ];
  });
  return { name: 'X', corpus, labels, observations };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const data = transferCases();
  for (const lang of new Set(data.labels)) {
    console.log(
      JSON.stringify(
        scoreVerbSet({
          ...data,
          name: lang,
          observations: data.observations.filter((o) => o.lang === lang),
        }),
      ),
    );
  }
  console.log(JSON.stringify(scoreVerbSet(data)));
}
