import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { phraseAction } from './engram-phrases.js';
import { localizedAction } from './engram-action.js';
import { observeSemantic } from './engram-hybrid-lab.js';
import { confirmed } from './engram-multilingual.js';
import { phraseReserve, phraseLocales } from './engram-phrase-reserve.js';
import { reserve, locales } from './engram-action-reserve.js';

export function evaluate(
  data: ReturnType<typeof phraseReserve> | ReturnType<typeof reserve>,
  labels: string[],
  retrieve: (q: string, lang: string, i: number) => number[],
) {
  const score = { positive: 0, negative: 0, hits: 0, wrong: 0, falsePositive: 0, free: 0 };
  data.observations.forEach(({ query, lang, gold, kind }, i) => {
    const rank = retrieve(query, lang, i)[0];
    if (gold === null) {
      score.negative++;
      if (rank) score.falsePositive++;
      return;
    }
    assert.equal(labels[gold - 1], lang);
    score.positive++;
    if (rank === gold) {
      score.hits++;
      if (kind === 'free') score.free++;
    } else if (rank) score.wrong++;
  });
  return score;
}
export function compareRules(data: Parameters<typeof evaluate>[0], labels: string[]) {
  const run = (fn: typeof phraseAction) =>
    evaluate(data, labels, (q, l) => fn(q, l, data.corpus, labels));
  return { baseline: run(localizedAction), phrases: run(phraseAction) };
}
async function experiment() {
  for (const key of [false, true, 'contextual'] as const)
    console.log(JSON.stringify(compareRules(reserve(key), locales(key))));
  const data = phraseReserve();
  assert.equal(
    createHash('sha256').update(JSON.stringify(data)).digest('hex'),
    '8cc0731328effa3b078b7559234bee07cf612703cf7084a7fea192fa60d20340',
  );
  const { rankings, focused, version, digest, corpus, observations } =
    await observeSemantic('phrases');
  assert.deepEqual({ corpus, observations }, data);
  const fts = evaluate(data, phraseLocales, (_q, _l, i) => rankings[i]);
  const vector = evaluate(data, phraseLocales, (q, l, i) => {
    const v = focused[corpus.length + i];
    const scores = focused
      .slice(0, corpus.length)
      .map((d) => d.reduce((sum, x, j) => sum + x * v[j], 0));
    return confirmed(q, corpus, scores, phraseAction(q, l, corpus, phraseLocales));
  });
  console.log(
    JSON.stringify({ version, digest, fts, vector, ...compareRules(data, phraseLocales) }),
  );
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await experiment();
