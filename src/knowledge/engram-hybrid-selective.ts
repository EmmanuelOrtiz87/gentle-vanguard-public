/** Evaluate a conservative fallback on two closed, disjoint multilingual fixtures. */
import { pathToFileURL } from 'node:url';
import { observe, rankVectors, rrf, metrics, compare, assess } from './engram-hybrid-lab.js';

const tokens = (s: string): string[] =>
  s
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .match(/[\p{L}\p{N}]+/gu) ?? [];

export function anchored(query: string, document: string) {
  const q = tokens(query),
    d = tokens(document);
  // These fixtures represent verb-first requests. Do not infer intent from an object alone.
  if (!q.length || q[0] !== d[0]) return false;
  return q.slice(1).some((t) => t.length >= 3 && t !== q[0] && d.includes(t));
}
type Observation = Awaited<ReturnType<typeof observe>>;
export function evidence({ corpus, observations, vectors, rankings, partial }: Observation) {
  const docs = vectors.slice(0, corpus.length);
  return observations.map(({ id, lang, kind, query, gold }, i) => {
    const v = vectors[docs.length + i];
    const vector = rankVectors(v, docs);
    const top = vector[0],
      fts = rankings[i],
      any = partial[i];
    const scores = docs
      .map((doc) => doc.reduce((s, x, j) => s + x * v[j], 0))
      .sort((a, b) => b - a);
    const gap = scores[0] - scores[1];
    const eligible = Boolean(top && any.includes(top) && anchored(query, corpus[top - 1]));
    return { id, lang, kind, gold, fts, vector, any, eligible, gap };
  });
}
type Evidence = ReturnType<typeof evidence>[number];
export function select(
  { fts, eligible, vector, gap }: Pick<Evidence, 'fts' | 'eligible' | 'vector' | 'gap'>,
  margin: number,
) {
  if (fts.length) return fts;
  return eligible && vector.length && gap > margin ? [vector[0]] : [];
}
function evaluate(rows: Evidence[], margin: number) {
  const results = rows.map((row) => ({ ...row, hybrid: select(row, margin) }));
  const status = assess(results);
  const baseline = results.map((r) => ({ ...r, hybrid: rrf(r.fts, r.vector) }));
  return {
    status,
    fts: metrics(results, 'fts'),
    rrf: metrics(baseline, 'hybrid'),
    candidate: metrics(results, 'hybrid'),
    byLanguage: Object.fromEntries(
      ['es', 'en', 'pt'].map((lang) => [
        lang,
        metrics(
          results.filter((r) => r.lang === lang),
          'hybrid',
        ),
      ]),
    ),
    ...compare(results, 'hybrid'),
    results,
  };
}
export function calibrate(rows: Evidence[]) {
  // Maximize correct additions subject to zero unsafe returns. Prefer the stricter margin for ties.
  const margins = [0, 0.02, 0.05, 0.1, 0.15, 0.2, 2];
  let chosen = 2,
    best = 0;
  const trials = margins.map((margin) => {
    const { wins, losses, unsafeReturns, status } = evaluate(rows, margin);
    if (status === 'NO_OBSERVED_LOSS' && wins.length > 0 && wins.length >= best) {
      best = wins.length;
      chosen = margin;
    }
    return {
      margin,
      wins: wins.length,
      losses: losses.length,
      unsafeReturns: unsafeReturns.length,
    };
  });
  return { chosen, trials };
}
async function run() {
  const calibration = await observe('calibration');
  const rows = evidence(calibration);
  const { chosen, trials } = calibrate(rows);
  const holdout = await observe('reserve');
  if (holdout.version !== calibration.version) throw Error('Engram version changed');
  const validation = evaluate(evidence(holdout), chosen);
  const status =
    validation.status === 'REGRESSION'
      ? 'REGRESSION'
      : validation.wins.length
        ? 'OBSERVED_GAIN'
        : 'NO_GAIN';
  return {
    version: holdout.version,
    model: holdout.model,
    digest: holdout.digest,
    chosen,
    trials,
    calibration: evaluate(rows, chosen),
    validation,
    status,
  };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv.length !== 2) throw Error('No arguments allowed');
    const report = await run();
    console.log(JSON.stringify(report));
    process.exitCode = report.status === 'OBSERVED_GAIN' ? 0 : 1;
  } catch (error) {
    console.error(
      JSON.stringify({
        status: 'INCONCLUSIVE',
        reason: error instanceof Error ? error.message : 'Unknown failure',
      }),
    );
    process.exitCode = 2;
  }
}
