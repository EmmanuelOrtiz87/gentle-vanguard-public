import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  cases,
  documents,
  reserveCases,
  reserveDocuments,
} from '../../src/knowledge/engram-hybrid-lab.js';
import {
  anchored,
  calibrate,
  select,
  evidence,
} from '../../src/knowledge/engram-hybrid-selective.js';

test('reservation is disjoint, balanced and includes native controls', () => {
  assert.equal(new Set([...documents, ...reserveDocuments]).size, 36);
  assert.equal(new Set([...cases, ...reserveCases].map((r) => r.query)).size, 126);
  for (const lang of ['en', 'es', 'pt']) {
    const subset = reserveCases.filter((r) => r.lang === lang);
    for (const kind of ['literal', 'hard', 'paraphrase'])
      assert.equal(new Set(subset.filter((r) => r.kind === kind).map((r) => r.gold)).size, 6);
    assert.equal(subset.filter((r) => r.gold === null).length, 3);
  }
});
test('action must lead and needs one distinct supporting word', () => {
  const doc = 'Archivar el canal de operaciones';
  for (const q of [
    '',
    'archivar',
    'archivar archivar',
    'archivar el',
    'eliminar canal',
    'no archivar canal',
  ])
    assert.equal(anchored(q, doc), false);
  assert.ok(anchored('ARChivar canal', doc));
  assert.ok(anchored('pausar impressao', 'Pausar fila de impressão'));
});
test('keeps the full native ranking and abstains on ties, weak margins or missing support', () => {
  const good = { fts: [], vector: [2, 1], eligible: true, gap: 0.1 };
  assert.deepEqual(select({ ...good, fts: [1, 2] }, 0), [1, 2]);
  assert.deepEqual(select(good, 0.05), [2]);
  assert.deepEqual(select(good, 0.1), []);
  for (const change of [{ eligible: false }, { gap: 0 }, { gap: NaN }, { vector: [] }]) {
    assert.deepEqual(select({ ...good, ...change }, 0), []);
  }
});
test('a strong lexical and vector candidate still requires native partial support', () => {
  const [row] = evidence({
    corpus: ['Hold task', 'End task'],
    observations: [{ id: 'a', lang: 'en', query: 'Hold task now', kind: 'hard', gold: 1 }],
    vectors: [
      [1, 0],
      [0, 1],
      [1, 0],
    ],
    rankings: [[]],
    partial: [[2]],
    version: 'test',
    model: 'test',
    digest: 'test',
  });
  assert.equal(row.eligible, false);
  assert.deepEqual(row.vector, [1]);
});
test('calibration penalizes unsupported returns, favors stricter ties and falls back to abstention', () => {
  const controls = cases
    .filter((r) => r.kind === 'literal')
    .map((r) => ({ ...r, fts: [r.gold!], any: [], vector: [], gap: 0, eligible: false }));
  const good = {
    id: 'ok',
    lang: 'en',
    kind: 'hard',
    gold: 1,
    fts: [],
    any: [1],
    vector: [1],
    gap: 0.07,
    eligible: true,
  };
  const miss = { ...good, id: 'bad', gold: null, gap: 0.04 };
  assert.equal(calibrate([...controls, good, miss]).chosen, 0.05);
  assert.equal(calibrate([...controls, good, { ...miss, gap: 0.09 }]).chosen, 2);
  assert.throws(() => calibrate([good]), /controls/);
});
