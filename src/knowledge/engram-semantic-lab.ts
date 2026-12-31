/** Comparison against the previous selective retrieval policy, on closed synthetic input only. */
import { strictEqual } from 'node:assert';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { observeSemantic, metrics, assess } from './engram-hybrid-lab.js';
import { evidence, select } from './engram-hybrid-selective.js';
import { compatible, intent } from './engram-semantic-intent.js';
import { sample } from './engram-semantic-reserve.js';

type Ranked = Pick<ReturnType<typeof evidence>[number], 'fts' | 'vector' | 'gap' | 'any'>;
export function choose(query: string, docs: string[], raw: Ranked, focus: Ranked) {
  const allowed = (id: number) => !!docs[id - 1] && compatible(query, docs[id - 1]);
  if (raw.fts.length) return allowed(raw.fts[0]) ? raw.fts.filter(allowed) : [];
  const first = focus.vector[0];
  if (
    !first ||
    !allowed(first) ||
    raw.vector[0] !== first ||
    !raw.any.includes(first) ||
    !(focus.gap > 0.05) ||
    !(raw.gap > 0)
  )
    return [];
  return [first];
}
// Terms are selected from document frequencies, never from the answers or a synonym list.
export function consensus(query: string, docs: string[], raw: Ranked, focus: Ranked) {
  if (raw.fts.length) return choose(query, docs, raw, focus);
  const first = focus.vector[0];
  if (
    !first ||
    raw.vector[0] !== first ||
    !(focus.gap > 0) ||
    !(raw.gap > 0) ||
    !raw.any.includes(first)
  )
    return [];
  const terms = (s: string) =>
    new Set(
      intent(s)
        .content.normalize('NFD')
        .replace(/\p{M}/gu, '')
        .match(/\p{L}{4,}/gu) ?? [],
    );
  const words = docs.map(terms),
    q = [...terms(query)];
  const discriminators = new Set<number>();
  for (const term of q) {
    const matches = words.flatMap((doc, i) => (doc.has(term) ? [i + 1] : []));
    if (matches.length === 1) discriminators.add(matches[0]);
  }
  if (
    discriminators.size !== 1 ||
    !discriminators.has(first) ||
    q.filter((term) => words[first - 1].has(term)).length < 2
  )
    return [];
  return compatible(query, docs[first - 1]) ? [first] : [];
}
const fixtureHash = 'd48f99a8cc43043af27e926a07cf4847f936d884dbe532c0d3d70871cd80aacd';
export function verifyFixture(second = false) {
  const { corpus, observations } = sample(second);

  if (new Set(observations.map((r) => r.query)).size !== observations.length)
    throw Error('Duplicate queries');
  const hash = createHash('sha256').update(JSON.stringify({ corpus, observations })).digest('hex');
  strictEqual(
    hash,
    second ? 'be41ecb62b145bd991956ca112fb5944a7adf6593547830e3b9454c59a2a6ad4' : fixtureHash,
    'Changed holdout',
  );
  return hash;
}
type Outcome = { kind: string; gold: number | null; hybrid: number[]; previous: number[] };
export function verdict(rows: Outcome[]) {
  if (!rows.length) throw Error('Empty comparison');
  const hit = (ids: number[], gold: number | null) => (ids[0] ?? null) === gold;
  if (rows.some((r) => !hit(r.hybrid, r.gold) && (hit(r.previous, r.gold) || r.hybrid.length)))
    return 'REGRESSION';
  return rows.some(
    (r) =>
      ['question', 'distant'].includes(r.kind) &&
      r.gold !== null &&
      hit(r.hybrid, r.gold) &&
      !hit(r.previous, r.gold),
  )
    ? 'OBSERVED_GAIN'
    : 'NO_GAIN';
}
async function run(second: boolean) {
  const fixtureHash = verifyFixture(second);
  const observed = await observeSemantic(second);
  const { corpus, observations } = observed;
  const previous = evidence(observed);
  const focused = evidence({ ...observed, vectors: observed.focused });
  const rows = previous.map((r, i) => ({
    id: r.id,
    lang: r.lang,
    kind: r.kind,
    gold: r.gold,
    fts: r.fts,
    vector: r.vector,
    previous: select(r, 0),
    hybrid: (second ? consensus : choose)(observations[i].query, corpus, r, focused[i]),
  }));
  const group = (subset: typeof rows) => ({
    native: metrics(subset, 'fts'),
    prior: metrics(
      subset.map((r) => ({ ...r, hybrid: r.previous })),
      'hybrid',
    ),
    candidate: metrics(subset, 'hybrid'),
  });
  const keys = [...new Set(rows.flatMap((r) => [r.lang, r.kind]))];
  const againstNative = assess(rows);
  return {
    status: againstNative === 'REGRESSION' ? 'REGRESSION' : verdict(rows),
    fixtureHash,
    version: observed.version,
    model: observed.model,
    digest: observed.digest,
    total: group(rows),
    groups: Object.fromEntries(
      keys.map((key) => [key, group(rows.filter((r) => r.lang === key || r.kind === key))]),
    ),
    rows,
  };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const second = process.argv[2] === '--consensus' && process.argv.length === 3;
    if (!second && process.argv.length !== 2) throw Error('Expected optional --consensus');
    const report = await run(second);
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
