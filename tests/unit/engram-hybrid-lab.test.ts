import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  cases,
  documents,
  parseNative,
  rrf,
  normalize,
  metrics,
  compare,
  assess,
  rankVectors,
} from '../../src/knowledge/engram-hybrid-lab.js';

test('balanced multilingual cases with explicit out-of-corpus examples', () => {
  assert.equal(new Set(documents).size, 18);
  assert.equal(new Set(cases.map((x) => x.query)).size, 63);
  for (const lang of ['es', 'en', 'pt']) {
    const rows = cases.filter((x) => x.lang === lang);
    for (const kind of ['literal', 'paraphrase', 'hard'])
      assert.equal(new Set(rows.filter((x) => x.kind === kind).map((x) => x.gold)).size, 6);
    assert.equal(rows.filter((x) => x.gold === null).length, 3);
  }
});
test('rejects output drift, partial results, unknown and duplicate Engram identities', () => {
  assert.deepEqual(
    parseNative('Found 2 memories:\n[1] #3 (decision) — a\n[2] #2 (decision) — b'),
    [3, 2],
  );
  assert.deepEqual(parseNative('No memories found for: "empty"'), []);
  for (const bad of [
    '',
    'Found 1 memories:',
    'Found 2 memories:\n[1] #1 (decision)\n[2] #1 (decision)',
    'Found 1 memory:\n[1] #77 (decision)',
  ])
    assert.throws(() => parseNative(bad));
});
test('vectors must match count, shape and norm and abstain below threshold', () => {
  const a = Array(384).fill(1);
  for (const bad of [[], [a, a], [[1]], [a.map(() => 0)], [a.map(() => NaN)], [a.map(() => '1')]])
    assert.throws(() => normalize(bad, 1));
  const [v] = normalize([a], 1);
  assert.deepEqual(rankVectors(v, [v.map((x) => -x), v]), [2]);
  assert.deepEqual(rankVectors(v, [v.map((x) => -x)]), []);
});
test('RRF boosts agreement, uses stable id ties and preserves empty results', () => {
  assert.deepEqual(rrf([1, 2, 3], [4, 2, 3]), [2, 3, 1, 4]);
  assert.deepEqual(rrf([], []), []);
  assert.deepEqual(rrf([7, 2], []), [7, 2]);
});
test('abstentions, false positives and rank changes are scored separately', () => {
  const rows = [
    { id: 'a', gold: 1, fts: [1], vector: [], hybrid: [2, 1] },
    { id: 'b', gold: 2, fts: [], vector: [2], hybrid: [2] },
    { id: 'c', gold: null, fts: [], vector: [2], hybrid: [2] },
  ];
  assert.deepEqual(metrics(rows, 'hybrid'), {
    queries: 3,
    positives: 2,
    correct: 1,
    returned: 3,
    precision1: 1 / 3,
    recall1: 0.5,
    recall3: 1,
    mrr5: 0.75,
    negatives: 1,
    falseAnswers: 1,
  });
  assert.deepEqual(compare(rows, 'hybrid'), {
    wins: ['b'],
    losses: ['a', 'c'],
    unsafeReturns: ['c'],
  });
  assert.equal(metrics(rows, 'fts').falseAnswers, 0);
  assert.equal(metrics(rows.slice(2), 'fts').precision1, null);
  assert.equal(metrics(rows.slice(2), 'fts').recall1, null);
  assert.throws(() => metrics([], 'fts'));
});

test('empty native control fails and wrong returns after abstention count as regressions', () => {
  const literal = documents.map((_, i) => ({
    kind: 'literal',
    id: String(i),
    gold: i + 1,
    fts: [i + 1],
    hybrid: [i + 1],
    vector: [],
  }));
  assert.throws(() => assess(literal.map((row) => ({ ...row, fts: [] }))), /controls/);
  assert.equal(assess(literal), 'NO_OBSERVED_LOSS');
  const wrong = { kind: 'hard', id: 'miss', gold: 3, fts: [], vector: [1], hybrid: [1] };
  assert.equal(assess([...literal, wrong]), 'REGRESSION');
  assert.deepEqual(compare([wrong], 'hybrid').unsafeReturns, ['miss']);
});
