/** Offline comparison on previously seen synthetic data. Never used by live recall. */
import { pathToFileURL } from 'node:url';
import { phraseAction } from './engram-phrases.js';
import { phraseReserve, phraseLocales } from './engram-phrase-reserve.js';
import { independentTransfer, lexicalMatch, sameConstraints } from './engram-paraphrase-lab.js';
import { sameEndpoint } from './engram-audio-lab.js';

// Only rewrite a leading action. Never discard the remainder, including dates and recipients.
const verbs: Record<string, string[][]> = {
  es: [
    ['encender', 'prendé', 'prender', 'enciende'],
    ['archivar', 'mandá al archivo'],
    ['cancelar', 'anular'],
    ['solicitar', 'pedir'],
    ['enviar', 'mandar'],
  ],
  en: [
    ['cancel', 'call off'],
    ['turn off', 'switch off'],
    ['turn on', 'switch on'],
    ['postpone', 'put off'],
    ['reserve', 'book'],
    ['approve', 'sign off on'],
  ],
  pt: [
    ['fechar', 'feche'],
    ['abrir', 'abra'],
    ['adiar', 'deixar para mais tarde'],
    ['desligar', 'desative'],
    ['comprar', 'adquirir'],
    ['informar', 'avisar'],
  ],
};
function canonical(text: string, lang: string) {
  const source = text.normalize('NFC').toLowerCase().trim().replace(/ +/gu, ' ');
  if (!Object.hasOwn(verbs, lang) || !/^[\p{L}\d @_-]+$/u.test(source)) return;
  for (const group of verbs[lang]) {
    for (const verb of group) {
      if (source.startsWith(verb + ' ')) return group[0] + source.slice(verb.length);
    }
  }
}

export function verbMatch(query: string, lang: string, docs: string[], labels: string[]) {
  const q = canonical(query, lang);
  if (!q || docs.length !== labels.length) return [];
  const hits = docs.flatMap((doc, i) =>
    labels[i] === lang &&
    canonical(doc, lang) === q &&
    sameConstraints(query, doc, lang) &&
    sameEndpoint(query, doc)
      ? [i + 1]
      : [],
  );
  return hits.length === 1 ? hits : [];
}

/** Only a terminal locative shared by both strings. Never rewrite leading no or não. */
export function portugueseLocation(query: string, doc: string) {
  function terminal(text: string) {
    const tokens = text.split(' ');
    if (/^\d{4}-\d{2}-\d{2}$/u.test(tokens.at(-1) ?? '')) tokens.pop();
    if (/^@[a-z][a-z0-9_]*$/u.test(tokens.at(-1) ?? '')) tokens.pop();
    if (tokens.at(-2) !== 'no' || !/^(\p{L}+)$/u.test(tokens.at(-3) ?? '')) return;
    const noun = tokens.at(-1);
    return noun && ['cadastro', 'sistema', 'arquivo', 'diretório'].includes(noun)
      ? noun
      : undefined;
  }
  const q = query.normalize('NFC').toLowerCase(),
    d = doc.normalize('NFC').toLowerCase();
  const location = terminal(q);
  if (!location || terminal(d) !== location) return false;
  const replace = (text: string) => text.replace(' no ' + location, ' em ' + location);
  return (
    phraseAction(q, 'pt', [d], ['pt'])[0] === 1 &&
    sameEndpoint(q, d) &&
    sameConstraints(replace(q), replace(d), 'pt')
  );
}
export function compareVerbs() {
  const h = phraseReserve();
  const sets = [
    { name: 'H', ...h, labels: phraseLocales },
    ...(['Q', 'R', 'S', 'T', 'U', 'V', 'W'] as const).map((name) => ({
      name,
      ...independentTransfer(name),
    })),
  ];
  return sets.map(scoreVerbSet);
}

export function scoreVerbSet({
  name,
  corpus,
  labels,
  observations,
}: {
  name: string;
  corpus: string[];
  labels: string[];
  observations: { lang: string; query: string; gold: number | null }[];
}) {
  const score = {
    name,
    positive: 0,
    negative: 0,
    baseline: 0,
    hits: 0,
    falsePositive: 0,
    wrong: 0,
    conflicts: 0,
  };
  for (const { lang, query, gold } of observations) {
    const index =
      phraseAction(query, lang, corpus, labels)[0] ?? lexicalMatch(query, lang, corpus, labels)[0];
    const old =
      index &&
      sameConstraints(query, corpus[index - 1], lang) &&
      sameEndpoint(query, corpus[index - 1])
        ? index
        : undefined;
    const next =
      index && lang === 'pt' && portugueseLocation(query, corpus[index - 1])
        ? index
        : verbMatch(query, lang, corpus, labels)[0];
    if (old && next && old !== next) score.conflicts++;
    const id = old && next && old !== next ? undefined : (old ?? next);
    if (gold === null) {
      score.negative++;
      if (id) score.falsePositive++;
    } else {
      score.positive++;
      if (old === gold) score.baseline++;
      if (id === gold) score.hits++;
      else if (id) score.wrong++;
    }
  }
  return score;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  console.log(JSON.stringify(compareVerbs()));
