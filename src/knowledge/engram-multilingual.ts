/** Lab only. All retrieval paths see the same native ranks and embeddings. */
import { strictEqual } from 'node:assert';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { observeSemantic } from './engram-hybrid-lab.js';
import { evidence } from './engram-hybrid-selective.js';
import { intent, compatible } from './engram-semantic-intent.js';
import { verifyFixture, choose, consensus } from './engram-semantic-lab.js';
import { actions, contrast, pilot } from './engram-multilingual-reserve.js';

export function verifyPilot() {
  const hash = createHash('sha256').update(JSON.stringify(pilot())).digest('hex');
  strictEqual(
    hash,
    '4637db4e5161371d48f2f62dc7c696e54c874987d76acbc20f742b29a6fdb6ed',
    'Changed pilot',
  );
  return hash;
}
async function diagnosePilot() {
  const hash = verifyPilot();
  const { corpus, observations, rankings, version } = await observeSemantic('pilot');
  const failed = observations.flatMap(({ id, query, kind, gold }, i) =>
    kind === 'literal' && rankings[i][0] !== gold
      ? [{ id, gold, fts: rankings[i], verbal: verbal(query, corpus, lexical(query, corpus)) }]
      : [],
  );
  return { status: 'INCONCLUSIVE', hash, version, failed };
}
export function verifyActions() {
  const hash = createHash('sha256').update(JSON.stringify(actions())).digest('hex');
  strictEqual(
    hash,
    '340c1518d8a7482585885197267c07084964ef5c6c4b97fd34d40265c63e6ffe',
    'Changed action reserve',
  );
  return hash;
}
export function verifyContrast() {
  const hash = createHash('sha256').update(JSON.stringify(contrast())).digest('hex');
  strictEqual(
    hash,
    '6a0ad943c54751aff4c1a8772dc8e64bdaad97c6665d322d78c22194e149c9c8',
    'Changed contrast reserve',
  );
  return hash;
}
const terms = (s: string) =>
  new Set(
    intent(s)
      .content.normalize('NFD')
      .replace(/\p{M}/gu, '')
      .match(/\p{L}{4,}/gu) ?? [],
  );

// Reject ties and any record incompatible with explicit constraints.
// Match all terms that exist anywhere in this corpus before checking metadata.
export function lexical(query: string, docs: string[]) {
  const sets = docs.map(terms);
  const anchors = [...terms(query)].filter((t) => sets.some((d) => d.has(t)));
  if (anchors.length < 2) return [];
  const hits = sets.flatMap((d, i) =>
    anchors.every((a) => d.has(a)) && compatible(query, docs[i]) ? [i + 1] : [],
  );
  return hits.length === 1 ? hits : [];
}
// Score only compatible documents. A slot match alone never constitutes retrieval evidence.
export function confirmed(query: string, docs: string[], scores: number[], hits: number[]) {
  if (hits.length !== 1 || scores.length !== docs.length || !scores.every(Number.isFinite))
    return [];
  const i = hits[0] - 1;
  const supports =
    scores[i] >= 0.5 &&
    compatible(query, docs[i]) &&
    scores.every((score, j) => i === j || score < scores[i] || !compatible(query, docs[j]));
  return supports ? hits : [];
}
// Controlled grammar: each title begins with an action. Demand one and only one
// known action token followed by a second, informative token from its object.
export function verbal(query: string, docs: string[], hits: number[]) {
  if (hits.length !== 1 || !docs[hits[0] - 1] || !compatible(query, docs[hits[0] - 1])) return [];
  const tokens = (s: string): string[] => intent(s).content.match(/\p{L}+/gu) ?? [];
  const titles = docs.map(tokens);
  const [action, ...object] = titles[hits[0] - 1];
  const known = new Set(titles.map((t) => t[0]));
  const words = tokens(query);
  const verbs = words.filter((w) => known.has(w));
  if (!action || verbs.length !== 1 || verbs[0] !== action) return [];
  return words.slice(words.indexOf(action) + 1).some((t) => t.length >= 4 && object.includes(t))
    ? hits
    : [];
}
type Outcome = { gold: number | null; result: number[] };
export function stats(rows: Outcome[]) {
  let correct = 0,
    wrong = 0,
    missed = 0,
    refused = 0,
    unsafe = 0;
  for (const { gold, result } of rows) {
    if (gold === null) {
      if (result.length) unsafe++;
      else refused++;
    } else if (!result.length) missed++;
    else if (result[0] === gold) correct++;
    else wrong++;
  }
  return { correct, wrong, missed, refused, unsafe };
}
async function compare(split: boolean | 'contrast' | 'actions') {
  const hash =
    split === 'actions'
      ? verifyActions()
      : split === 'contrast'
        ? verifyContrast()
        : verifyFixture(split);
  const seen = await observeSemantic(split);
  const { corpus, observations, version, model, digest, focused } = seen;
  const raw = evidence(seen);
  const focus = evidence({ ...seen, vectors: focused });
  const rows = raw.map((r, i) => {
    const { id, lang, kind, gold, fts } = r,
      query = observations[i].query;
    const v = focused[corpus.length + i];
    const scores = focused
      .slice(0, corpus.length)
      .map((d) => d.reduce((sum, x, k) => sum + x * v[k], 0));
    const words = lexical(query, corpus);
    const hybrid = confirmed(query, corpus, scores, words);
    return {
      id,
      lang,
      kind,
      gold,
      results: {
        fts,
        dual: choose(query, corpus, r, focus[i]),
        consensus: consensus(query, corpus, r, focus[i]),
        words,
        hybrid,
        verbal: verbal(query, corpus, words),
      },
    };
  });
  const literal = rows.filter((r) => r.kind === 'literal');
  if (literal.length !== 18 || literal.some((r) => r.results.fts[0] !== r.gold))
    throw Error('Missing native controls for ' + hash);
  const keys = ['fts', 'dual', 'consensus', 'words', 'hybrid', 'verbal'] as const;
  const groups = ['all', ...new Set(rows.flatMap((r) => [r.lang, r.kind]))];
  const summary = Object.fromEntries(
    groups.map((g) => {
      const subset = rows.filter((r) => g === 'all' || r.lang === g || r.kind === g);
      return [
        g,
        Object.fromEntries(
          keys.map((key) => [
            key,
            stats(subset.map((r) => ({ gold: r.gold, result: r.results[key] }))),
          ]),
        ),
      ];
    }),
  );
  const blocked = (key: 'hybrid' | 'verbal') =>
    rows.some((r) => {
      const best = r.results[key][0] ?? null;
      return best !== r.gold && (best !== null || r.results.fts[0] === r.gold);
    });
  return {
    status: blocked('hybrid') || blocked('verbal') ? 'BLOCKED' : 'MEASURED',
    hybridBlocked: blocked('hybrid'),
    verbalBlocked: blocked('verbal'),
    hash,
    version,
    model,
    digest,
    summary,
    rows,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv.length === 3 && process.argv[2] === '--pilot') {
      console.log(JSON.stringify(await diagnosePilot()));
      process.exitCode = 2;
    } else {
      if (process.argv.length !== 2) throw Error('No input accepted');
      for (const split of ['actions', false, true, 'contrast'] as const) {
        const report = await compare(split);
        console.log(JSON.stringify(report));
        if (report.status === 'BLOCKED') process.exitCode = 1;
      }
    }
  } catch (error) {
    console.error(
      JSON.stringify({
        status: 'INCONCLUSIVE',
        reason: error instanceof Error ? error.message : 'Unknown',
      }),
    );
    process.exitCode = 2;
  }
}
