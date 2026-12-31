import { strictEqual } from 'node:assert';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { observeSemantic } from './engram-hybrid-lab.js';
import { lexical, verbal, confirmed, stats } from './engram-multilingual.js';
import { resolveAction, localizedAction } from './engram-action.js';
import { reserve, locales } from './engram-action-reserve.js';

type Split = 'paired' | 'separated' | 'contextual';
const hashes = {
  contextual: '1d99261c37a541e9936ca7ff6e29137fbd0e49114976ea2876c42db249498813',
  paired: '63ca21c7bdde03e30ac9ef48830e248b7d9c75fe2272be82dcebcb56105680e5',
  separated: '2c31a17fd03d666060b8e25235a4e663fde749c3d5049dc21663946b79a4d6b1',
};
export function verifyActionReserve(split: Split) {
  const fixture = reserve(split === 'contextual' ? split : split === 'separated');
  const hash = createHash('sha256').update(JSON.stringify(fixture)).digest('hex');
  strictEqual(hash, hashes[split], 'Changed action fixture');
  return hash;
}
async function compare(split: Split) {
  const hash = verifyActionReserve(split);
  const { corpus, observations, version, model, digest, rankings, focused } =
    await observeSemantic(split);
  const labels = locales(split === 'contextual' ? split : split === 'separated');
  const rows = observations.map(({ id, lang, kind, query, gold }, i) => {
    const action = resolveAction(query, corpus);
    const v = focused[corpus.length + i];
    const scores = focused
      .slice(0, corpus.length)
      .map((d) => d.reduce((sum, x, k) => sum + x * v[k], 0));
    return {
      id,
      lang,
      kind,
      gold,
      results: {
        fts: rankings[i],
        verbal: verbal(query, corpus, lexical(query, corpus)),
        action,
        localized: localizedAction(query, lang, corpus, labels),
        vectorCheck: confirmed(query, corpus, scores, action),
      },
    };
  });
  const literals = rows.filter((r) => r.kind === 'literal');
  const failed = literals.filter((r) => r.results.fts[0] !== r.gold);
  if (literals.length !== 18 || failed.length)
    return { split, hash, version, model, digest, status: 'INCONCLUSIVE', failed };
  const engines = ['fts', 'verbal', 'action', 'localized', 'vectorCheck'] as const;
  const groups = ['all', ...new Set(rows.flatMap((r) => [r.kind, r.lang]))];
  const summary = Object.fromEntries(
    groups.map((g) => {
      const subset = rows.filter((r) => g === 'all' || r.lang === g || r.kind === g);
      return [
        g,
        Object.fromEntries(
          engines.map((k) => [
            k,
            stats(subset.map((r) => ({ gold: r.gold, result: r.results[k] }))),
          ]),
        ),
      ];
    }),
  );
  const status = adjudicate(rows);
  const localizedStatus = adjudicate(
    rows.map((r) => ({ ...r, results: { ...r.results, action: r.results.localized } })),
  );
  return { split, hash, version, model, digest, status, localizedStatus, summary, rows };
}
type Row = {
  gold: number | null;
  kind: string;
  lang: string;
  results: { action: number[]; fts: number[]; verbal: number[] };
};
export function adjudicate(rows: Row[]) {
  const gains = new Set<string>();
  for (const {
    gold,
    kind,
    lang,
    results: { action, fts, verbal },
  } of rows) {
    if (action.length > 1 || (action.length && action[0] !== gold)) return 'BLOCKED';
    if (gold === null) continue;
    if (fts[0] === gold || verbal[0] === gold) {
      if (action[0] !== gold) return 'BLOCKED';
    } else if (action[0] === gold) gains.add(lang + '-' + kind);
  }
  return ['es', 'en', 'pt'].every((l) =>
    ['synonym', 'inflected'].every((k) => gains.has(l + '-' + k)),
  )
    ? 'MEASURED_GAIN'
    : 'NO_GAIN';
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv.length !== 2) throw Error('Fixed synthetic inputs only');
    let code = 0;
    for (const split of ['contextual', 'paired', 'separated'] as const) {
      const report = await compare(split);
      console.log(JSON.stringify(report));
      code = Math.max(
        code,
        report.status === 'INCONCLUSIVE'
          ? 2
          : report.status === 'MEASURED_GAIN' && report.localizedStatus === 'MEASURED_GAIN'
            ? 0
            : 1,
      );
    }
    process.exitCode = code;
  } catch (err) {
    console.error(
      JSON.stringify({
        status: 'INCONCLUSIVE',
        reason: err instanceof Error ? err.message : 'Unknown',
      }),
    );
    process.exitCode = 2;
  }
}
