/**
 * Compare two local qa:skill-catalog --json --discovery reports. No network or execution.
 * node --import tsx src/tools/native-discovery-comparison.ts before.json after.json
 * A rank of zero means absent. New series are reported separately, never as a gain.
 */
import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import { readJsonOrThrow } from '../core/json-io.js';

const result = z
  .object({
    query: z.string().min(1),
    expected: z.string().min(1),
    first: z.string().min(1).nullable(),
    rank: z.number().int().nonnegative(),
  })
  .refine((r) => (r.rank === 1) === (r.expected === r.first) && (r.rank === 0 || r.first !== null));
type Result = z.infer<typeof result>;

function readSeries(report: unknown) {
  const { summary } = z.object({ summary: z.record(z.string(), z.unknown()) }).parse(report);
  const series = new Map<string, Map<string, Result>>();
  const seen = new Set<string>();
  for (const [name, group] of Object.entries(summary)) {
    if (!group || typeof group !== 'object' || !('results' in group)) continue;
    const results = z.array(result).min(1).parse(group.results);
    const questions = new Map<string, Result>();
    for (const row of results) {
      const key = row.query.trim().normalize('NFC');
      if (!key || seen.has(key)) throw new Error('Consulta vacía o duplicada en el informe.');
      seen.add(key);
      questions.set(key, row);
    }
    series.set(name, questions);
  }
  if (!series.size) throw new Error('Se necesita un informe con --json --discovery.');
  return series;
}

function counts(rows: Result[]) {
  return {
    first: rows.filter((r) => r.rank === 1).length,
    top3: rows.filter((r) => r.rank > 0 && r.rank <= 3).length,
    missing: rows.filter((r) => r.rank === 0).length,
  };
}

type Pair = { before: Result; after: Result };
function summarize(pairs: Pair[]) {
  const rank = (row: Result) => row.rank || Infinity;
  const improved = pairs.filter((p) => rank(p.after) < rank(p.before)).length;
  const regressed = pairs.filter((p) => rank(p.after) > rank(p.before)).length;
  return {
    questions: pairs.length,
    before: counts(pairs.map((p) => p.before)),
    after: counts(pairs.map((p) => p.after)),
    improved,
    regressed,
    unchanged: pairs.length - improved - regressed,
  };
}

export function compareDiscovery(before: unknown, after: unknown) {
  const original = readSeries(before);
  const candidate = readSeries(after);
  const all: Pair[] = [];
  const series = [];
  for (const [name, previous] of original) {
    const current = candidate.get(name);
    if (previous.size !== current?.size) throw new Error('Falta una serie o cambió su tamaño.');
    const pairs: Pair[] = [];
    for (const [key, row] of previous) {
      const match = current.get(key);
      if (!match || row.expected !== match.expected)
        throw new Error('Cambió la consulta o su objetivo.');
      pairs.push({ before: row, after: match });
    }
    for (const pair of pairs) all.push(pair);
    series.push({ name, ...summarize(pairs) });
  }
  const newSeries = [...candidate]
    .filter(([name]) => !original.has(name))
    .map(([name, group]) => ({ name, questions: group.size, ...counts([...group.values()]) }));
  return { total: summarize(all), series, newSeries };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  if (args.length !== 2)
    throw new Error('Se necesitan dos archivos locales, primero la medición inicial.');
  const report = compareDiscovery(readJsonOrThrow(args[0]), readJsonOrThrow(args[1]));
  console.log(JSON.stringify(report, null, 2));
}
