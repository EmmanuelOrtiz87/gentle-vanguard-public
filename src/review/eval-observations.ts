import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';

const label = z.string().trim().min(1);
const identity = { id: label, input: z.json() };
const ratio = z.number().min(0).max(1);
const record = z.record(z.string(), z.unknown());
export const suiteName = z.string().regex(/^[a-zA-Z0-9_-]+$/);
export const suiteSchema = z.object({
  name: suiteName,
  version: label,
  config: z.object({ timeout: z.number().positive(), model: label }).partial().optional(),
  cases: z
    .array(
      z.strictObject({
        ...identity,
        required: z.boolean().default(true),
        scorer: label,
        expected: record,
      }),
    )
    .min(1),
});

const observations = z.strictObject({
  suite: suiteName,
  version: label,
  cases: z.array(z.strictObject({ ...identity, actual: record })),
});
const gates = z.object({
  defaultMinScore: ratio,
  defaultMinPassRate: ratio,
  gates: z.record(
    suiteName,
    z.object({
      minScore: ratio.optional(),
      minPassRate: ratio.optional(),
      blockPipeline: z.boolean(),
      alertOnFail: z.boolean(),
    }),
  ),
});

type Suite = z.infer<typeof suiteSchema>;
const count = z.int().nonnegative();
const observedCount = z.strictObject({ count });
const http = z.strictObject({ status: z.int().min(100).max(599) });
const status = z.union([
  z.strictObject({ status: label }),
  z.strictObject({ statusText: label }).transform(({ statusText }) => ({ status: statusText })),
]);

function matches({ scorer, expected }: Suite['cases'][number], actual: unknown): boolean {
  switch (scorer) {
    case 'min-results':
      return (
        observedCount.parse(actual).count >=
        z.strictObject({ minResults: count }).parse(expected).minResults
      );
    case 'max-results':
      return (
        observedCount.parse(actual).count <=
        z.strictObject({ maxResults: count }).parse(expected).maxResults
      );
    case 'contains-kind': {
      const { kinds } = z.strictObject({ kinds: z.array(label) }).parse(actual);
      const { kind, minResults } = z
        .strictObject({ kind: label, minResults: count.default(1) })
        .parse(expected);
      return kinds.length >= minResults && kinds.includes(kind);
    }
    case 'http-status':
      return http.parse(actual).status === http.parse(expected).status;
    case 'status-ok':
      if (status.parse(expected).status !== 'ok') throw new Error('Expected status must be ok');
      return status.parse(actual).status === 'ok';
    default:
      throw new Error('Unknown scorer');
  }
}

/** Only explicit observations can establish a result. Never store the input or raw output. */
export function evaluateObservations(suite: Suite, evidence: unknown, config: unknown) {
  const policy = gates.parse(config);
  const gate = policy.gates[suite.name];
  if (!Object.hasOwn(policy.gates, suite.name))
    throw new Error('No configured gate for this suite');
  const minScore = gate.minScore ?? policy.defaultMinScore;
  const minPassRate = gate.minPassRate ?? policy.defaultMinPassRate;
  const observed = observations.parse(evidence);
  if (observed.suite !== suite.name || observed.version !== suite.version)
    throw new Error('Observation suite or version differs');
  const byId = new Map(observed.cases.map((item) => [item.id, item]));
  if (byId.size !== observed.cases.length || byId.size !== suite.cases.length)
    throw new Error('Missing, extra or duplicate observations');

  const cases = suite.cases.map((item) => {
    const observation = byId.get(item.id);
    if (!observation || !isDeepStrictEqual(item.input, observation.input))
      throw new Error(`Missing, duplicate or mismatched case: ${item.id}`);
    byId.delete(item.id);
    const start = performance.now();
    const passed = matches(item, observation.actual);
    return {
      id: item.id,
      required: item.required,
      status: passed ? 'pass' : 'fail',
      score: passed ? 1 : 0,
      latencyMs: Math.round(performance.now() - start),
      error: null,
    };
  });
  const passed = cases.filter((c) => c.status === 'pass').length;
  const passRate = passed / cases.length;
  const avgScore = cases.reduce((sum, c) => sum + c.score, 0) / cases.length;
  const thresholdMet = passRate >= minPassRate && avgScore >= minScore;
  const requiredFailed = cases.some((c) => c.required && c.status === 'fail');
  const verdict = requiredFailed
    ? 'FAIL'
    : thresholdMet
      ? 'PASS'
      : gate.blockPipeline
        ? 'FAIL'
        : 'WARNING';
  return {
    verdict,
    totalCases: cases.length,
    passed,
    failed: cases.length - passed,
    avgScore,
    passRate,
    gate: { ...gate, minScore, minPassRate, thresholdMet, requiredFailed },
    cases,
  };
}
