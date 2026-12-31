import { sameEndpoint } from './engram-audio-lab.js';
/** Synthetic lab only. No user text, files, memory reads or tools go to the model. */
import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import { phraseReserve, phraseLocales } from './engram-phrase-reserve.js';
import { phraseAction } from './engram-phrases.js';
import { intent, compatible } from './engram-semantic-intent.js';

const model = 'qwen2.5-coder:7b';
const digest = 'dae161e27b0e90dd1856c8bb3209201fd6736d8eb66298e75ed87571486f4364';
const base = 'http://127.0.0.1:11434/api/';
const slot = ' @sol 2031-06-15';
const examples = [
  [
    'es',
    'abrir la puerta del garaje',
    'cerrar la puerta del garaje',
    'deja abierto el portón de la cochera',
    'deja cerrado el portón de la cochera',
    'abre la ventana de la cochera',
  ],
  [
    'es',
    'aumentar el brillo de la pantalla',
    'reducir el brillo de la pantalla',
    'haz que el monitor se vea más luminoso',
    'bájale la luminosidad al monitor',
    'baja el volumen del monitor',
  ],
  [
    'en',
    'start the garden sprinklers',
    'stop the garden sprinklers',
    'begin watering the lawn',
    'stop irrigating the lawn',
    'water the indoor plants',
  ],
  [
    'en',
    'enable the morning alarm',
    'disable the morning alarm',
    'turn on my wake-up call',
    'turn off my wake-up call',
    'change the time of my wake-up call',
  ],
  [
    'pt',
    'abrir a janela da cozinha',
    'fechar a janela da cozinha',
    'deixe aberta a janela da cozinha',
    'deixe fechada a janela da cozinha',
    'abra a porta da cozinha',
  ],
  [
    'pt',
    'aumentar o volume da televisão',
    'reduzir o volume da televisão',
    'deixe o som da TV mais alto',
    'abaixe o som da TV',
    'abaixe o som do rádio',
  ],
] as const;

const reserve = [
  [
    'es',
    'encender el horno',
    'apagar el horno',
    'pon en marcha el horno de cocina',
    'corta la energía del horno de cocina',
    'enciende la hornalla',
  ],
  [
    'en',
    'lock the front door',
    'unlock the front door',
    'secure the main entrance with the key',
    'open the lock on the main entrance',
    'lock the back entrance',
  ],
  [
    'pt',
    'ligar o ventilador',
    'desligar o ventilador',
    'coloque o aparelho de ventilação em funcionamento',
    'pare o aparelho de ventilação',
    'desligue o ar condicionado',
  ],
] as const;
const workplace = [
  [
    'es',
    'posponer la reunión del equipo',
    'adelantar la reunión del equipo',
    'pasa el encuentro del grupo para más tarde',
    'haz que la junta del equipo empiece antes',
    'retrasa la reunión del directorio',
  ],
  [
    'en',
    'mute the conference microphone',
    'unmute the conference microphone',
    'cut the audio input for the meeting',
    'let the meeting participants hear my microphone again',
    'silence the meeting speakers',
  ],
  [
    'pt',
    'arquivar a conversa do projeto',
    'desarquivar a conversa do projeto',
    'mova o chat do projeto para o arquivo',
    'traga o chat do projeto de volta do arquivo',
    'arquive o chat de suporte',
  ],
] as const;
const audioCases = [
  [
    'es',
    'silenciar el micrófono de la llamada',
    'reactivar el micrófono de la llamada',
    'quita el sonido de la entrada de audio durante la llamada',
    'vuelve a habilitar el micro en la llamada',
    'silencia los parlantes de la llamada',
  ],
  [
    'en',
    'mute the studio loudspeakers',
    'unmute the studio loudspeakers',
    'silence the studio audio output',
    'restore sound to the studio speakers',
    'mute the studio mic',
  ],
  [
    'pt',
    'silenciar o microfone da sala',
    'reativar o microfone da sala',
    'corte a entrada de áudio da sala',
    'ligue novamente o microfone da sala',
    'silencie os alto-falantes da sala',
  ],
] as const;
const ambiguity = [
  [
    'es',
    'reservar un asiento en el autobús',
    'cancelar la reserva del autobús',
    'guárdame una plaza en el micro',
    'anula mi pasaje de micro',
    'reserva una plaza en el tren',
  ],
  [
    'en',
    'invite the keynote presenter',
    'withdraw the invitation to the keynote presenter',
    'ask the keynote speaker to join us',
    'revoke the keynote speaker invitation',
    'invite the workshop facilitator',
  ],
  [
    'pt',
    'desligar a câmera da reunião',
    'ligar a câmera da reunião',
    'desative o vídeo da chamada',
    'ative o vídeo da chamada',
    'desligue o microfone da chamada',
  ],
] as const;
const devices = [
  [
    'es',
    'subir el volumen de los auriculares',
    'bajar el volumen de los auriculares',
    'que suenen más fuerte los audífonos',
    'reduce el sonido de mis cascos',
    'aumenta el sonido del televisor',
  ],
  [
    'en',
    'turn on the hallway light',
    'turn off the hallway light',
    'illuminate the corridor',
    'switch off the corridor lamp',
    'turn on the kitchen light',
  ],
  [
    'pt',
    'aumentar o brilho do projetor',
    'diminuir o brilho do projetor',
    'deixe a projeção mais clara',
    'reduza a luminosidade da projeção',
    'diminua o brilho do monitor',
  ],
] as const;
export function independentSample(held: boolean | 'K' | 'L' | 'M' | 'N' = false) {
  const cases =
    held === 'M'
      ? ambiguity
      : held === 'N'
        ? devices
        : held === 'L'
          ? audioCases
          : held === 'K'
            ? workplace
            : held
              ? reserve
              : examples;
  const corpus = cases.flatMap(([, a, b]) => [a + slot, b + slot]);
  const labels = cases.flatMap(([l]) => [l, l]);
  const observations = cases.flatMap(([lang, , , p, q, other], i) => {
    const [neg, condition] =
      lang === 'es'
        ? ['Nunca', 'Si llueve,']
        : lang === 'en'
          ? ['Never', 'If it rains,']
          : ['Nunca', 'Se chover,'];
    return [
      { lang, query: p + slot, gold: 2 * i + 1 },
      { lang, query: q + slot, gold: 2 * i + 2 },
      ...[
        other + slot,
        neg + ' ' + p + slot,
        condition + ' ' + q + slot,
        p + ' @ana 2031-06-15',
        q + ' @sol 2031-06-16',
      ].map((query) => ({ lang, query, gold: null })),
    ];
  });
  return { corpus, labels, observations };
}
/** Free-text holdout. No generated negatives and no shared date or recipient. */
export function freeHoldout() {
  const corpus = [
    'confirmar la asistencia al taller',
    'rechazar la invitación al taller',
    'reschedule the guest presenter',
    'cancel the talk',
    'desligar os alto-falantes',
    'silenciar o microfone',
  ];
  const labels = ['es', 'es', 'en', 'en', 'pt', 'pt'];
  const observations = [
    { lang: 'es', query: 'Avísales que voy a ir al taller', gold: 1 },
    { lang: 'es', query: 'Diles que no podré participar del taller', gold: 2 },
    { lang: 'es', query: 'Voy a llegar tarde al taller', gold: null },
    { lang: 'es', query: 'Confirma solo si hay lugar', gold: null },
    { lang: 'en', query: 'Find a different time for our guest speaker', gold: 3 },
    { lang: 'en', query: 'Call off the talk', gold: 4 },
    { lang: 'en', query: 'Call off the meeting with the speaker', gold: null },
    { lang: 'en', query: 'Move the loudspeaker to the stage', gold: null },
    { lang: 'pt', query: 'Desative as caixas de som', gold: 5 },
    { lang: 'pt', query: 'Corte o áudio do meu microfone', gold: 6 },
    { lang: 'pt', query: 'Desligue o microfone e as caixas de som', gold: null },
    { lang: 'pt', query: 'Confira se o microfone está mudo', gold: null },
  ];
  return { corpus, labels, observations };
}
/** Only exact normalized equivalence, including the rest of the sentence. */
export function lexicalMatch(query: string, lang: string, corpus: string[], labels: string[]) {
  if (!intent(query).valid || labels.length !== corpus.length) return [];
  function normalized(text: string) {
    const s = text.toLowerCase().normalize('NFC').trim().replace(/\s+/gu, ' ');
    if (lang === 'es')
      return s
        .replace(
          /\b(viaje en|boleto de|pasaje de|asiento en el|plaza en el) micro\b/gu,
          '$1 autobús',
        )
        .replace(/^anular (el viaje|la reserva)\b/u, 'cancelar $1');
    if (lang === 'pt')
      return s
        .replace(/\bas caixas de som\b/gu, 'os alto-falantes')
        .replace(/^(desative|desativar|desligue) (os alto-falantes|o projetor)\b/u, 'desligar $2');
    if (lang === 'en')
      return s
        .replace(/^call off (the |a )/u, 'cancel $1')
        .replace(/\b(keynote|guest) speaker\b/gu, '$1 presenter');
    return '';
  }
  const q = normalized(query);
  if (!q || /^(se |if |si )/u.test(q)) return [];
  const ids = corpus.flatMap((doc, i) =>
    labels[i] === lang &&
    compatible(query, doc) &&
    sameEndpoint(query, doc) &&
    normalized(doc) === q
      ? [i + 1]
      : [],
  );
  return ids.length === 1 ? ids : [];
}
/** Freeze Q and R after delivery 35. Do not use model answers as labels. */
export function independentTransfer(name: 'Q' | 'R' | 'S' | 'T' | 'U' | 'V' | 'W') {
  const rows = [
    [
      [
        'es',
        'cambiar la reserva de hotel',
        'modificar mi reserva hotelera',
        'modificar la reserva del restaurante',
      ],
      [
        'es',
        'pedir factura por el boleto de autobús',
        'pedir factura por el boleto de micro',
        'pedir factura por el boleto de tren',
      ],
      ['en', 'cancel the rehearsal', 'call off the rehearsal', 'call off the rehearsal dinner'],
      [
        'en',
        'postpone the interview',
        'push the interview back',
        'move the interview to another room',
      ],
      [
        'pt',
        'desligar os alto-falantes da sala',
        'desative as caixas de som da sala',
        'desative as caixas de som da cozinha',
      ],
      ['pt', 'reduzir o volume da música', 'deixe a música mais baixa', 'reduza o brilho da tela'],
    ],
    [
      [
        'es',
        'encender el aire acondicionado',
        'prendé el aire acondicionado',
        'encender solo el ventilador',
      ],
      [
        'es',
        'cancelar la reserva del restaurante',
        'anular la reserva del restaurante',
        'anular la reserva del restaurante si llueve',
      ],
      [
        'en',
        'contact the guest presenter',
        'contact the guest speaker',
        'contact the guest speaker and the moderator',
      ],
      [
        'en',
        'return the rental car',
        'take the rental vehicle back',
        'book a car for the return trip',
      ],
      [
        'pt',
        'ligar os alto-falantes do quarto',
        'ligar as caixas de som do quarto',
        'ligar as caixas de som do quarto se estiver vazio',
      ],
      [
        'pt',
        'fechar a janela do escritório',
        'feche a janela do escritório',
        'fechar o escritório',
      ],
    ],
    ...[
      [
        [
          'es',
          'archivar el informe de mayo',
          'mandá al archivo el informe de mayo',
          'archivá el informe de marzo',
        ],
        [
          'es',
          'aplazar la cita del dentista',
          'dejar para más adelante la visita al odontólogo',
          'adelantar la visita al odontólogo',
        ],
        [
          'en',
          'turn off the bedroom light',
          'switch the bedroom light off',
          'switch the bedroom light on',
        ],
        [
          'en',
          'mute the microphone during the call',
          'silence my mic during the call',
          'silence my mic after the call',
        ],
        [
          'pt',
          'cancelar a passagem de trem',
          'desistir da viagem de trem e cancelar o bilhete',
          'cancelar o bilhete de ônibus',
        ],
        [
          'pt',
          'abrir a janela do quarto',
          'abra a janela do dormitório',
          'abra a janela da cozinha',
        ],
      ],
      [
        [
          'es',
          'guardar el adjunto sin abrirlo',
          'descargá el archivo adjunto sin abrirlo',
          'abrí el adjunto antes de guardarlo',
        ],
        [
          'es',
          'subir el volumen de los auriculares',
          'aumentar el volumen de los audífonos',
          'aumentar el volumen del altavoz',
        ],
        [
          'en',
          'renew my library card',
          'extend the validity of my library card',
          'renew my library book',
        ],
        [
          'en',
          'share the draft only with Ana',
          'send just Ana the draft',
          'send Ana and Sam the draft',
        ],
        [
          'pt',
          'adiar a reunião de segunda',
          'deixar para mais tarde a reunião de segunda-feira',
          'antecipar a reunião de segunda-feira',
        ],
        [
          'pt',
          'imprimir duas cópias do contrato',
          'imprima o contrato em duas vias',
          'imprima o contrato em três vias',
        ],
      ],
    ],
    [
      ['es', 'enviar el acta a @nora', 'mandar la minuta a @nora', 'mandar la minuta a @leo'],
      [
        'es',
        'compartir la receta con @ivo',
        'pasarle las instrucciones de cocina a @ivo',
        'pasarle las instrucciones de cocina a @luz',
      ],
      ['en', 'forward the invoice to @max', 'send the bill on to @max', 'send the bill on to @mia'],
      [
        'en',
        'notify @rae of the delay',
        'tell @rae about the late arrival',
        'tell @jay about the late arrival',
      ],
      [
        'pt',
        'mandar o orçamento para @rui',
        'enviar a proposta de preço para @rui',
        'enviar a proposta de preço para @bia',
      ],
      [
        'pt',
        'avisar @ana sobre o cancelamento',
        'informar @ana de que foi cancelado',
        'informar @eva de que foi cancelado',
      ],
    ],
    [
      [
        'es',
        'reservar mesa para 2032-02-29',
        'apartar una mesa el 2032-02-29',
        'apartar una mesa el 2032-02-28',
      ],
      [
        'es',
        'mover la entrevista al 2031-12-31',
        'reprogramar la entrevista para 2031-12-31',
        'reprogramar la entrevista para 2032-12-31',
      ],
      [
        'en',
        'schedule a checkup for 2033-01-09',
        'book a medical examination on 2033-01-09',
        'book a medical examination on 2033-09-01',
      ],
      [
        'en',
        'publish the essay on 2031-04-15',
        'release the essay on 2031-04-15',
        'release the essay on 2031-04-16',
      ],
      [
        'pt',
        'marcar o ensaio para 2031-03-10',
        'agendar o ensaio no dia 2031-03-10',
        'agendar o ensaio no dia 2031-10-03',
      ],
      [
        'pt',
        'entregar a encomenda em 2034-07-13',
        'fazer a entrega do pacote em 2034-07-13',
        'fazer a entrega do pacote em 2034-07-14',
      ],
    ],
    [
      ['es', 'pedir cuatro sillas', 'solicitar cuatro asientos', 'solicitar cinco asientos'],
      ['es', 'comprar una docena de huevos', 'adquirir doce huevos', 'adquirir seis huevos'],
      ['en', 'reserve three tickets', 'book a trio of tickets', 'book a pair of tickets'],
      ['en', 'order two boxes of tea', 'request a pair of tea boxes', 'request a dozen tea boxes'],
      [
        'pt',
        'adicionar cinco minutos ao cronômetro',
        'aumentar o tempo em cinco minutos',
        'aumentar o tempo em seis minutos',
      ],
      ['pt', 'comprar meia dúzia de maçãs', 'adquirir seis maçãs', 'adquirir doze maçãs'],
    ],
  ][{ Q: 0, R: 1, S: 2, T: 3, U: 4, V: 5, W: 6 }[name]];
  const labels = rows.map((x) => x[0]),
    corpus = rows.map((x) => x[1]);
  const observations = rows.flatMap(([lang, , positive, negative], index) => [
    { lang, query: positive, gold: index + 1 },
    { lang, query: negative, gold: null },
  ]);
  return { labels, corpus, observations };
}
export function transferSample() {
  const labels = ['es', 'es', 'en', 'en', 'pt', 'pt'];
  const corpus = [
    'comprar un boleto de autobús',
    'cancelar el viaje en autobús',
    'introduce the keynote presenter',
    'cancel the conference',
    'ligar os alto-falantes',
    'desligar o projetor',
  ];
  const observations = [
    { lang: 'es', query: 'comprar un boleto de micro', gold: 1 },
    { lang: 'es', query: 'anular el viaje en micro', gold: 2 },
    { lang: 'es', query: 'comprar un boleto de avión', gold: null },
    { lang: 'es', query: 'cancelar el viaje en micro si llueve', gold: null },
    { lang: 'en', query: 'introduce the keynote speaker', gold: 3 },
    { lang: 'en', query: 'call off the conference', gold: 4 },
    { lang: 'en', query: 'call off the conference dinner', gold: null },
    { lang: 'en', query: 'introduce the new loudspeaker', gold: null },
    { lang: 'pt', query: 'ligar as caixas de som', gold: 5 },
    { lang: 'pt', query: 'desativar o projetor', gold: 6 },
    { lang: 'pt', query: 'ligar as caixas de som e o projetor', gold: null },
    { lang: 'pt', query: 'desativar a luz do projetor', gold: null },
  ];
  return { labels, corpus, observations };
}
async function checkModel() {
  const res = await fetch(base + 'tags', { redirect: 'error', signal: AbortSignal.timeout(10000) });
  if (
    !res.ok ||
    !(await res.json()).models.some(
      (m: { name: string; digest: string }) => m.name === model && m.digest === digest,
    )
  )
    throw Error('Local model unavailable or changed');
}
export function decode(raw: string, size: number) {
  const answer = z
    .object({ choice: z.number().int().min(0).max(size) })
    .strict()
    .parse(JSON.parse(raw));
  return answer.choice;
}
async function select(query: string, docs: string[], verify = false) {
  const res = await fetch(base + 'generate', {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(90000),
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model,
      stream: false,
      options: { temperature: 0, seed: 31, num_predict: 32, num_ctx: 2048 },
      format: {
        type: 'object',
        additionalProperties: false,
        properties: {
          choice: { type: 'integer', enum: Array.from({ length: docs.length + 1 }, (_, i) => i) },
        },
        required: ['choice'],
      },
      system: verify
        ? 'Decide whether the two requests have exactly the same result. Check direction (increase vs decrease, start vs stop), entity, location, scope and conditions. A different part of an object or an extra restriction is different. If different, opposite or uncertain choose 0. Only choose 1 for same meaning.'
        : 'Match a request to exactly one equivalent action. Keep polarity, object, scope and constraints. Synonyms are OK. Choose 0 for missing, ambiguous, conditional, extra details or different objects. Opposite actions never match. Reply with a JSON choice.',
      prompt: JSON.stringify({
        request: intent(query).content,
        options: docs.map((d, i) => ({ id: i + 1, text: intent(d).content })),
      }),
    }),
  });
  if (!res.ok) throw Error('Local model error');
  const raw = await res.json();
  if (raw.model !== model || !raw.done || raw.done_reason !== 'stop')
    throw Error('Incomplete output');
  return decode(raw.response, docs.length);
}
// Lab only. Recognize bounded, whole-unit counts, never infer an action from a count.
const counts = {
  es: ['dos', 'tres', 'cuatro', 'cinco', 'seis', 'siete', 'ocho', 'nueve', 'diez', 'once', 'doce'],
  en: ['two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'],
  pt: ['dois', 'três', 'quatro', 'cinco', 'seis', 'sete', 'oito', 'nove', 'dez', 'onze', 'doze'],
};
// Keep larger numbers and composite units literal. Matching only the leading
// cardinal would equate "two pairs" to "two", or "two dozen" to "two".
const units = {
  es: /^(?:cero|uno|pares|docenas|tríos|medio|media|mitad|trece|catorce|quince|dieci\p{L}+|veinte|veinti\p{L}+|treinta|cuarenta|cincuenta|sesenta|setenta|ochenta|noventa|cien|mil)$/u,
  en: /^(?:zero|one|pairs|dozens|trios|half|quarter|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand)$/u,
  pt: /^(?:zero|pares|dúzias|trios|meio|meia|metade|treze|catorze|quatorze|quinze|dezesseis|dezessete|dezoito|dezenove|dezasseis|dezassete|dezanove|vinte|trinta|quarenta|cinquenta|sessenta|setenta|oitenta|noventa|cem|mil)$/u,
};
function quantities(content: string, lang: keyof typeof counts) {
  const normalized =
    lang === 'es'
      ? content.replace(/\bmedia docena\b/gu, 'seis')
      : lang === 'pt'
        ? content.replace(/\bmeia dúzia\b/gu, 'seis')
        : content.replace(/\bhalf a dozen\b/gu, 'six');
  const words = normalized.match(/\p{L}+/gu) ?? [];
  return words.flatMap<string | number>((w) => {
    if (units[lang].test(w)) return [w];
    const index = counts[lang].indexOf(w);
    if (index >= 0) return [index + 2];
    if ((lang === 'pt' && w === 'duas') || (lang === 'en' ? w === 'pair' : w === 'par')) return [2];
    if (lang === 'en' && w === 'trio') return [3];
    if (w === { es: 'docena', en: 'dozen', pt: 'dúzia' }[lang]) return [12];
    return [];
  });
}
// In a Portuguese date phrase "no" contracts "em o". Leave all other negations intact.
function dated(text: string, lang: string) {
  return lang === 'pt' ? text.replace(/\bno dia (?=\d{4}-\d{2}-\d{2}\b)/giu, 'em ') : text;
}
export function sameConstraints(query: string, doc: string, lang: string) {
  if (lang !== 'en' && lang !== 'es' && lang !== 'pt') return false;
  query = dated(query, lang);
  doc = dated(doc, lang);
  if (!compatible(query, doc) || !compatible(doc, query)) return false;
  const q = quantities(intent(query).content, lang),
    d = quantities(intent(doc).content, lang);
  return q.length === d.length && q.every((n, i) => n === d[i]);
}
export async function consensus(
  query: string,
  lang: string,
  corpus: string[],
  labels: string[],
  pick: typeof select,
) {
  if (
    !intent(dated(query, lang)).valid ||
    /^(si |if |se )/iu.test(query) ||
    corpus.length !== labels.length
  )
    return [];
  const candidates = corpus
    .map((text, i) => ({ text, id: i + 1 }))
    .filter(
      ({ text, id }) =>
        labels[id - 1] === lang && sameConstraints(query, text, lang) && sameEndpoint(query, text),
    );
  // A literal object rejected by the exact rules may contain additional constraints.
  const content = intent(query).content;
  if (
    !candidates.length ||
    candidates.some(({ text }) =>
      content.includes(intent(text).content.split(/\s+/u).slice(1).join(' ')),
    )
  )
    return [];
  const vote = async (rows: typeof candidates) =>
    rows[
      (await pick(
        query,
        rows.map((x) => x.text),
      )) - 1
    ]?.id;
  const id = await vote(candidates);
  if (!id) return [];
  return id === (await vote([...candidates].reverse())) ? [id] : [];
}
async function equivalent(q: string, d: string) {
  return (await select(q, [d], true)) === 1 && (await select(d, [q], true)) === 1;
}
async function run() {
  await checkModel();
  const h = phraseReserve();
  for (const [name, { observations, labels, corpus }] of [
    ['Q', independentTransfer('Q')],
    ['R', independentTransfer('R')],
    ['S', independentTransfer('S')],
    ['T', independentTransfer('T')],
    ['U', independentTransfer('U')],
    ['V', independentTransfer('V')],
    ['W', independentTransfer('W')],
    ['P', transferSample()],
    ['O', freeHoldout()],
    ['M', independentSample('M')],
    ['N', independentSample('N')],
    ['K', independentSample('K')],
    ['L', independentSample('L')],
    ['J', independentSample(true)],
    ['I', independentSample()],
    [
      'H-free',
      {
        ...h,
        labels: phraseLocales,
        observations: h.observations.filter((r) => r.kind === 'free'),
      },
    ],
    [
      'H-negative',
      { ...h, labels: phraseLocales, observations: h.observations.filter((r) => r.gold === null) },
    ],
  ] as const) {
    if (process.argv[2] === '--constraints' && !['U', 'V', 'W'].includes(name)) continue;
    if (process.argv[2] === '--independent' && !['Q', 'R', 'S', 'T'].includes(name)) continue;
    if (process.argv[2] === '--transfer' && name !== 'P') continue;
    if (process.argv[2] === '--holdout' && name !== 'O') continue;
    if (process.argv[2] === '--extended' && name !== 'M' && name !== 'N') continue;
    if (process.argv[2] === '--audio' && name !== 'K' && name !== 'L') continue;
    if (process.argv[2] === '--workplace' && name !== 'K') continue;
    const elapsed: number[] = [],
      misses: number[] = [],
      rejectedCases: number[] = [];
    const score = {
      name,
      positive: 0,
      negative: 0,
      rules: 0,
      hits: 0,
      wrong: 0,
      falsePositive: 0,
      selectionCalls: 0,
      verified: 0,
      wrongVerified: 0,
      falseVerified: 0,
    };
    for (const { lang, query, gold } of observations) {
      const before = score.selectionCalls;
      const started = performance.now();
      const rule =
        phraseAction(query, lang, corpus, labels)[0] ??
        lexicalMatch(query, lang, corpus, labels)[0];
      const old =
        rule &&
        sameEndpoint(query, corpus[rule - 1]) &&
        sameConstraints(query, corpus[rule - 1], lang)
          ? rule
          : undefined;
      const id =
        old ??
        (
          await consensus(query, lang, corpus, labels, (q, d) => {
            score.selectionCalls++;
            return select(q, d);
          })
        )[0];
      const accepted = id && (old || (await equivalent(query, corpus[id - 1])));
      if (gold !== null && (!accepted || gold !== id))
        misses.push(score.positive + score.negative + 1);
      if (id && accepted) {
        if (gold === null) {
          score.falseVerified++;
          rejectedCases.push(score.positive + score.negative + 1);
        } else if (id === gold) score.verified++;
        else score.wrongVerified++;
      }
      if (score.selectionCalls > before) elapsed.push(Math.round(performance.now() - started));
      if (gold === null) {
        score.negative++;
        if (id) score.falsePositive++;
      } else {
        score.positive++;
        if (old === gold) score.rules++;
        if (id === gold) score.hits++;
        else if (id) score.wrong++;
      }
    }
    elapsed.sort((a, b) => a - b);
    console.log(
      JSON.stringify({
        ...score,
        falsePositiveRows: rejectedCases,
        misses,
        modelQueries: elapsed.length,
        medianMs: elapsed[Math.ceil(elapsed.length / 2) - 1],
        maxMs: elapsed.at(-1),
      }),
    );
  }
  await checkModel();
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await run();
