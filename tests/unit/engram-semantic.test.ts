import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  consensus,
  choose,
  verifyFixture,
  verdict,
} from '../../src/knowledge/engram-semantic-lab.js';
import { intent, compatible } from '../../src/knowledge/engram-semantic-intent.js';
import { sample } from '../../src/knowledge/engram-semantic-reserve.js';
import {
  documents,
  reserveDocuments,
  cases,
  reserveCases,
} from '../../src/knowledge/engram-hybrid-lab.js';

test('fixed holdout differs from previous data and includes all three languages', () => {
  const { corpus, observations } = sample(false);
  verifyFixture();
  verifyFixture(true);
  const other = sample(true);
  assert.equal(new Set([...documents, ...reserveDocuments, ...corpus, ...other.corpus]).size, 72);
  assert.equal(
    new Set([...cases, ...reserveCases, ...observations, ...other.observations].map((r) => r.query))
      .size,
    348,
  );
  assert.equal(new Set([...documents, ...reserveDocuments, ...corpus]).size, 54);
  assert.equal(new Set([...cases, ...reserveCases, ...observations].map((c) => c.query)).size, 237);
  assert.equal(new Set(observations.map((c) => c.id)).size, 111);
  for (const lang of ['es', 'en', 'pt']) {
    const subset = observations.filter((c) => c.lang === lang);
    assert.equal(subset.length, 37);
    for (const kind of ['question', 'literal', 'distant'])
      assert.equal(new Set(subset.filter((c) => c.kind === kind).map((c) => c.gold)).size, 6);
    assert.equal(subset.filter((c) => c.gold === null).length, 19);
  }
});
const document = 'Deliver boxes @LEE 2028-02-29';
const ranking = { fts: [] as number[], vector: [1], gap: 0.12, any: [1] };
test('extract only explicit slots and reject missing requested context', () => {
  assert.deepEqual(intent(document), {
    content: 'deliver boxes',
    recipient: 'lee',
    date: '2028-02-29',
    valid: true,
  });
  assert.ok(compatible('ship boxes @lee', document));
  assert.ok(!compatible('ship boxes @lee', 'deliver boxes'));
  assert.ok(!compatible('ship boxes 2028-02-29', 'deliver boxes'));
  for (const q of [
    'ship boxes @amy',
    'deliver boxes 2028-02-28',
    'deliver @lee @bob',
    'deliver @@@',
    'deliver 2027-02-29',
    'deliver 12/2',
    'deliver tomorrow',
    '2028-02-29 @lee',
  ])
    assert.ok(!compatible(q, document));
});
test('negations and conflicting slots override literal hits as well as vector evidence', () => {
  for (const q of [
    'NO entregar',
    'NÃO entregar',
    'Não entregar',
    'never deliver',
    'do not deliver',
    "don't deliver",
    'deliver @mike',
    'deliver 2028-02-12',
  ]) {
    for (const fts of [[], [1]])
      assert.deepEqual(choose(q, [document], { ...ranking, fts }, ranking), []);
  }
});
test('abstains on ties, weak gap, missing native support or disagreement between views', () => {
  const q = 'ship boxes';
  assert.deepEqual(choose(q, [document], ranking, ranking), [1]);
  for (const delta of [
    { vector: [] },
    { vector: [2] },
    { any: [] },
    { gap: 0 },
    { gap: Number.NaN },
  ])
    assert.deepEqual(choose(q, [document], { ...ranking, ...delta }, ranking), []);
  assert.deepEqual(choose(q, [document], ranking, { ...ranking, gap: 0.05 }), []);
  assert.deepEqual(choose(q, [document], ranking, { ...ranking, vector: [] }), []);
});
test('requires a correct new paraphrase and rejects regression even with larger gains', () => {
  const win = { kind: 'question', gold: 1, previous: [], hybrid: [1] };
  assert.equal(verdict([win]), 'OBSERVED_GAIN');
  assert.equal(verdict([{ ...win, kind: 'literal' }]), 'NO_GAIN');
  for (const loss of [
    { ...win, gold: null },
    { ...win, previous: [1], hybrid: [] },
    { ...win, hybrid: [2] },
  ])
    assert.equal(verdict([win, win, loss]), 'REGRESSION');
  assert.throws(() => verdict([]));
});

test('consensus requires a unique discriminator and second shared term', () => {
  const docs = ['Edit daily schedule @alex', 'Publish monthly schedule @alex'];
  assert.deepEqual(consensus('Change daily schedule', docs, ranking, ranking), [1]);
  for (const q of [
    'Change schedule',
    'Change daily',
    'Daily monthly schedule',
    'Change daily schedule @mike',
    'Never edit daily schedule',
  ])
    assert.deepEqual(consensus(q, docs, ranking, ranking), []);
  assert.deepEqual(consensus('Change daily schedule', docs, ranking, { ...ranking, gap: 0 }), []);
});
