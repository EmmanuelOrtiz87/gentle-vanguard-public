import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  lexical,
  verbal,
  verifyActions,
  confirmed,
  verifyPilot,
  verifyContrast,
  stats,
} from '../../src/knowledge/engram-multilingual.js';
import { actions, contrast, pilot } from '../../src/knowledge/engram-multilingual-reserve.js';
import { sample } from '../../src/knowledge/engram-semantic-reserve.js';

test('counterfactual holdout is disjoint and contains every contrast in each language', () => {
  verifyContrast();
  const { corpus, observations } = contrast();
  const all = [sample(false), sample(true), contrast()];
  assert.equal(new Set(all.flatMap((x) => x.corpus)).size, 54);
  assert.equal(new Set(all.flatMap((x) => x.observations.map((r) => r.query))).size, 318);
  for (const lang of ['es', 'en', 'pt']) {
    const rows = observations.filter((r) => r.lang === lang);
    assert.equal(rows.length, 32);
    assert.equal(rows.filter((r) => r.gold === null).length, 14);
    assert.equal(new Set(rows.map((r) => r.kind)).size, 10);
  }
  for (const r of observations.filter((r) => r.kind === 'literal'))
    assert.equal(corpus[r.gold! - 1], r.query);
});
const docs = [
  'Archivo de órdenes @eli 2028-01-14',
  'Archivo de órdenes @eli 2028-01-15',
  'Archivo de órdenes @ana 2028-01-14',
];
const q = 'Buscar archivo ordenes @eli 2028-01-15';
test('only one intersection of terms and explicit slots can win, independent of order', () => {
  assert.deepEqual(lexical(q, docs), [2]);
  assert.deepEqual(lexical(q, [docs[1], docs[0], docs[2]]), [1]);
  for (const s of [
    'Archivo de órdenes',
    'archivo órdenes @eli',
    'archivo órdenes 2028-01-14',
    'archivo órdenes @ana 2028-01-15',
    'órdenes @ana',
    'No ' + q,
  ])
    assert.deepEqual(lexical(s, docs), []);
});
test('focused vector confirmation is conditional on compatibility and unique winner', () => {
  assert.deepEqual(confirmed(q, docs, [0.99, 0.5, 0.91], [2]), [2]);
  assert.deepEqual(confirmed(q, docs, [0.99, 0.5, 0.91], [1]), []);
  for (const scores of [[1, 0.4, 0.7], [1, NaN, 0.8], []])
    assert.deepEqual(confirmed(q, docs, scores, [2]), []);
  for (const scores of [
    [0.8, 0.8, 0.3],
    [0.9, 0.8, 0.3],
  ])
    assert.deepEqual(confirmed('archivo órdenes', docs, scores, [2]), []);
  assert.deepEqual(confirmed(q, docs, [0.1, 0.9, 0.2], []), []);
});
test('wrong positive, false return and abstention remain distinct', () => {
  assert.deepEqual(
    stats([
      { gold: null, result: [] },
      { gold: null, result: [1] },
      { gold: 1, result: [2] },
      { gold: 2, result: [2] },
      { gold: 1, result: [] },
    ]),
    { correct: 1, wrong: 1, missed: 1, refused: 1, unsafe: 1 },
  );
});

test('action reserve contains three novel pairs per language, no duplicated queries', () => {
  verifyActions();
  const d = actions();
  const all = [sample(false), sample(true), contrast(), d];
  assert.equal(new Set(all.flatMap((x) => x.corpus)).size, 72);
  assert.equal(new Set(all.flatMap((x) => x.observations.map((r) => r.query))).size, 435);
  for (const lang of ['es', 'en', 'pt']) {
    const rows = d.observations.filter((r) => r.lang === lang);
    assert.equal(rows.length, 39);
    assert.equal(rows.filter((r) => r.gold === null).length, 21);
  }
});
test('one known action must precede a matching object term', () => {
  const titles = ['Reduce sound level', 'Increase sound level'];
  assert.deepEqual(verbal('Can I reduce the sound level?', titles, [1]), [1]);
  for (const query of [
    'Increase sound level',
    'Reduce and increase sound level',
    'Never reduce sound level',
    'Sound level',
    'Sound level reduce',
    'Reduce power',
    'Reduce reduce sound level',
    'Reduced sound level',
  ]) {
    assert.deepEqual(verbal(query, titles, [1]), []);
  }
  assert.deepEqual(verbal('Reduce sound level', titles, []), []);
});

test('retain pilot unchanged and distinguish the two literal actions from their prefixed opposites', () => {
  verifyPilot();
  const { corpus } = pilot();
  for (const i of [7, 15])
    assert.deepEqual(verbal(corpus[i - 1], corpus, lexical(corpus[i - 1], corpus)), [i]);
});
