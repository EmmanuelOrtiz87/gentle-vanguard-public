/** Export the existing blind study locally, without invoking providers. */
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { readJsonOrThrow } from '../core/json-io.js';
import { prepareStudy } from './native-paired-study.js';

export function exportStudy(parent: string) {
  const { prompts, schedule, grading, rubric } = prepareStudy();
  mkdirSync(parent, { recursive: true });
  const dir = mkdtempSync(join(parent, 'study-'));
  const save = (file: string, data: unknown) =>
    writeFileSync(join(dir, file), JSON.stringify(data, null, 2) + '\n', { flag: 'wx' });
  mkdirSync(join(dir, 'prompts'));
  for (const { id, prompt } of prompts) save(join('prompts', id + '.json'), { prompt });
  save('coordinator.json', schedule);
  save('reviewer.json', { grading, rubric });
  return dir;
}

const label = z.string().trim().min(1);
const count = z.number().int().nonnegative().nullable();
const identity = { blindId: z.uuid(), id: label };
const run = z.strictObject({
  ...identity,
  round: z.number().int(),
  variant: z.enum(['A', 'B']),
  effectiveModel: label.nullable(),
  effectiveEffort: label.nullable(),
  tools: z.array(label).nullable(),
  elapsedMs: z.number().nonnegative().nullable(),
  freshInput: count,
  cachedInput: count,
  output: count,
  cost: z.number().nonnegative().nullable(),
  budgetCut: z.boolean().nullable(),
  retries: count,
});
const grade = z.strictObject({
  ...identity,
  answer: label.nullable(),
  correct: z.boolean().nullable(),
  omissions: count,
  verifiedSources: count,
  outOfScope: count,
});

// Avoid echoing participant text, model names or assignments in diagnostics.
function load<T>(file: string, schema: z.ZodType<T>): T {
  let raw: unknown;
  try {
    raw = readJsonOrThrow(file);
  } catch {
    throw new Error('No se pudo leer el archivo del estudio: ' + file);
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success)
    throw new Error(
      'Formato inválido en ' + file + ' (' + parsed.error.issues[0].path.join('.') + ')',
    );
  return parsed.data;
}

function inspectStudy(dir: string) {
  const template = prepareStudy();
  const rows = load(join(dir, 'coordinator.json'), z.array(run));
  const review = load(
    join(dir, 'reviewer.json'),
    z.strictObject({ grading: z.array(grade), rubric: z.array(z.unknown()) }),
  );
  if (!isDeepStrictEqual(template.rubric, review.rubric)) throw new Error('Rúbrica distinta');
  for (const { id, prompt } of template.prompts) {
    const input = load(join(dir, 'prompts', id + '.json'), z.strictObject({ prompt: z.string() }));
    if (input.prompt !== prompt) throw new Error('Consigna distinta: ' + id);
  }
  const grades = new Map(review.grading.map((g) => [g.blindId, g]));
  if (
    rows.length !== template.schedule.length ||
    grades.size !== rows.length ||
    grades.size !== review.grading.length ||
    new Set(rows.map((r) => r.blindId)).size !== rows.length
  )
    throw new Error('Faltan filas o hay identificadores duplicados');
  const profiles = { A: new Set<string>(), B: new Set<string>() };
  const runs = rows.map((r, i) => {
    const expected = template.schedule[i];
    const g = grades.get(r.blindId);
    if (
      !g ||
      g.id !== r.id ||
      expected.id !== r.id ||
      expected.round !== r.round ||
      expected.variant !== r.variant
    )
      throw new Error('Asignación inválida en fila ' + (i + 1));
    const scores = [g.correct, g.omissions, g.verifiedSources, g.outOfScope];
    if (!g.answer && scores.some((x) => x !== null))
      throw new Error('Calificación sin respuesta en fila ' + (i + 1));
    const profile =
      r.effectiveModel && r.effectiveEffort
        ? JSON.stringify([r.effectiveModel, r.effectiveEffort])
        : null;
    if (profile) profiles[r.variant].add(profile);
    return {
      row: r,
      score: g,
      answered: g.answer !== null,
      graded: scores.every((x) => x !== null),
      profile,
      tools: r.tools && JSON.stringify([...new Set(r.tools)].sort()),
      cut: r.budgetCut,
      metrics: [r.elapsedMs, r.freshInput, r.cachedInput, r.output, r.cost, r.retries].every(
        (x) => x !== null,
      ),
    };
  });
  const pairs = {
    pending: 0,
    ungraded: 0,
    unknown: 0,
    cut: 0,
    mixedProfiles: 0,
    sameProfile: 0,
    differentTools: 0,
    matched: 0,
  };
  let matchedWithMetrics = 0;
  const matched: { A: (typeof runs)[number]; B: (typeof runs)[number] }[] = [];
  for (let i = 0; i < runs.length; i += 2) {
    const a = runs[i],
      b = runs[i + 1];
    if (a.cut || b.cut) pairs.cut++;
    else if (!a.answered || !b.answered) pairs.pending++;
    else if (!a.graded || !b.graded) pairs.ungraded++;
    else if (!a.profile || !b.profile || !a.tools || !b.tools || a.cut === null || b.cut === null)
      pairs.unknown++;
    else if (profiles.A.size > 1 || profiles.B.size > 1) pairs.mixedProfiles++;
    else if (a.profile === b.profile) pairs.sameProfile++;
    else if (a.tools !== b.tools) pairs.differentTools++;
    else {
      pairs.matched++;
      matched.push(a.row.variant === 'A' ? { A: a, B: b } : { A: b, B: a });
      if (a.metrics && b.metrics) matchedWithMetrics++;
    }
  }
  const status = {
    answers: runs.filter((r) => r.answered).length,
    graded: runs.filter((r) => r.graded).length,
    pairs,
    matchedWithMetrics,
  };
  return { status, matched, rows };
}

export function studyStatus(dir: string) {
  return inspectStudy(dir).status;
}

/** Coordinator only. Compare each metric on the same subset for A and B. */
export function studyQuality(dir: string) {
  const { matched, status, rows } = inspectStudy(dir);
  // Different tasks are not repetitions of one experiment.
  function distribution(values: number[]) {
    if (!values.length) return null;
    const sorted = values.sort((a, b) => a - b);
    const middle = Math.floor(sorted.length / 2);
    return {
      min: sorted[0],
      median: sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2,
      max: sorted[sorted.length - 1],
    };
  }
  const repetitions = [...new Set(rows.map((r) => r.id))].map((id) => {
    const planned = rows.filter((r) => r.id === id);
    const order = planned
      .filter((_, i) => i % 2 === 0)
      .map((r) => (r.variant === 'A' ? 'AB' : 'BA'));
    const pairs = matched.filter((p) => p.A.row.id === id);
    const measured = pairs.flatMap(({ A, B }) => {
      const a = A.row.elapsedMs,
        b = B.row.elapsedMs;
      if (a === null || b === null) return [];
      return [{ a, b, order: order[A.row.round - 1] }];
    });
    return {
      id,
      planned: order.length,
      matched: pairs.length,
      timed: measured.length,
      plannedOrder: order,
      timedOrder: measured.map((r) => r.order),
      elapsedMs: {
        A: distribution(measured.map((r) => r.a)),
        B: distribution(measured.map((r) => r.b)),
        pairedAMinusB: distribution(measured.map((r) => r.a - r.b)),
      },
    };
  });
  const totals = () => ({
    correct: 0,
    complete: 0,
    omissions: 0,
    verifiedSources: 0,
    outOfScope: 0,
  });
  const result = { A: totals(), B: totals(), both: 0, onlyA: 0, onlyB: 0, neither: 0 };
  const sharedGaps = new Map<string, number>();
  for (const pair of matched) {
    const complete = { A: false, B: false };
    for (const side of ['A', 'B'] as const) {
      const s = pair[side].score,
        t = result[side];
      if (
        s.correct === null ||
        s.omissions === null ||
        s.outOfScope === null ||
        s.verifiedSources === null
      )
        throw new Error('Par sin evaluación completa');
      if (s.correct) t.correct++;
      t.omissions += s.omissions;
      t.outOfScope += s.outOfScope;
      t.verifiedSources += s.verifiedSources;
      complete[side] = s.correct === true && s.omissions === 0 && s.outOfScope === 0;
      if (complete[side]) t.complete++;
    }
    if (complete.A && complete.B) result.both++;
    else if (complete.A) result.onlyA++;
    else if (complete.B) result.onlyB++;
    else {
      result.neither++;
      const id = pair.A.row.id;
      sharedGaps.set(id, (sharedGaps.get(id) ?? 0) + 1);
    }
  }
  function metric(key: 'elapsedMs' | 'freshInput' | 'cachedInput' | 'output' | 'cost' | 'retries') {
    let A = 0,
      B = 0,
      pairs = 0;
    for (const pair of matched) {
      const a = pair.A.row[key],
        b = pair.B.row[key];
      if (a === null || b === null) continue;
      A += a;
      B += b;
      pairs++;
    }
    return { pairs, A: pairs ? A : null, B: pairs ? B : null };
  }
  return {
    matched: matched.length,
    repetitions,
    incompleteOnBothSides: Object.fromEntries(sharedGaps),
    gradedOutsidePairs: status.graded - 2 * matched.length,
    ...result,
    metrics: {
      elapsedMs: metric('elapsedMs'),
      freshInput: metric('freshInput'),
      cachedInput: metric('cachedInput'),
      output: metric('output'),
      cost: metric('cost'),
      retries: metric('retries'),
    },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  if (!args.length) console.log(exportStudy(resolve('.runtime', 'studies')));
  else if (args.length === 2 && args[0] === '--status')
    console.log(JSON.stringify(studyStatus(resolve(args[1])), null, 2));
  else if (args.length === 2 && args[0] === '--quality')
    console.log(JSON.stringify(studyQuality(resolve(args[1])), null, 2));
  else throw new Error('Uso: native-study-kit.ts [--status directorio | --quality directorio]');
}
