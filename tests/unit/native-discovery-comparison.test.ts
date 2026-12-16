import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compareDiscovery } from '../../src/tools/native-discovery-comparison.js';

function sample(...ranks: number[]) {
  return {
    summary: {
      discovery: {
        results: ranks.map((rank, i) => ({
          query: 'private example ' + i,
          expected: 'target',
          first: rank === 1 ? 'target' : rank ? 'other' : null,
          rank,
        })),
      },
    },
  };
}

test('matches questions by identity and counts gains and losses behind a flat first-place rate', () => {
  const after = sample(2, 1, 3, 0, 5);
  after.summary.discovery.results.reverse();
  const result = compareDiscovery(sample(1, 2, 0, 4, 5), after);
  assert.deepEqual(result.total, {
    questions: 5,
    before: { first: 1, top3: 2, missing: 1 },
    after: { first: 1, top3: 3, missing: 1 },
    improved: 2,
    regressed: 2,
    unchanged: 1,
  });
  assert.equal(JSON.stringify(result).includes('private example'), false);
});

test('separates a new series and never credits it to the previous sample', () => {
  const after = {
    summary: {
      ...sample(1).summary,
      extra: { results: [{ query: 'new', expected: 'target', rank: 1, first: 'target' }] },
    },
  };
  const report = compareDiscovery(sample(1), after);
  assert.equal(report.total.questions, 1);
  assert.equal(report.total.improved, 0);
  assert.deepEqual(report.newSeries, [
    { name: 'extra', questions: 1, first: 1, top3: 1, missing: 0 },
  ]);
  assert.throws(() => compareDiscovery(after, sample(1)));
});

test('rejects changing the target, removing a question or reusing a query', () => {
  const changed = sample(0, 0);
  changed.summary.discovery.results[0].expected = 'different';
  assert.throws(() => compareDiscovery(sample(0, 0), changed));
  assert.throws(() => compareDiscovery(sample(1, 2), sample(1)));
  const duplicate = sample(0, 0);
  duplicate.summary.discovery.results[1].query = 'private example 0';
  assert.throws(() => compareDiscovery(sample(0, 0), duplicate));
  const repeated = { summary: { ...sample(1).summary, extra: sample(1).summary.discovery } };
  assert.throws(() => compareDiscovery(sample(1), repeated));
});

test('rejects missing discovery output, impossible ranks and inconsistent first places', () => {
  for (const invalid of [
    { summary: { documents: 3 } },
    sample(),
    sample(-1),
    sample(1.5),
    sample(NaN),
  ]) {
    assert.throws(() => compareDiscovery(invalid, sample(1)));
  }
  const bad = sample(1);
  bad.summary.discovery.results[0].first = 'other';
  assert.throws(() => compareDiscovery(sample(1), bad));
});
