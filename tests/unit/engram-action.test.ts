import assert from 'node:assert/strict';
import { test } from 'node:test';
import { localizedAction, resolveAction } from '../../src/knowledge/engram-action.js';
import { verifyActionReserve, adjudicate } from '../../src/knowledge/engram-action-lab.js';
import { reserve } from '../../src/knowledge/engram-action-reserve.js';
import { actions, contrast, pilot } from '../../src/knowledge/engram-multilingual-reserve.js';
import { sample } from '../../src/knowledge/engram-semantic-reserve.js';

test('three frozen multilingual fixtures disjoint from each other and prior holdouts', () => {
  verifyActionReserve('paired');
  verifyActionReserve('contextual');
  verifyActionReserve('separated');
  const all = [
    sample(false),
    sample(true),
    contrast(),
    actions(),
    pilot(),
    reserve(false),
    reserve(true),
    reserve('contextual'),
  ];
  const docs = all.flatMap((x) => x.corpus),
    queries = all.flatMap((x) => x.observations.map((r) => r.query));
  assert.equal(new Set(docs).size, docs.length);
  assert.equal(new Set(queries).size, queries.length);
  for (const distinct of [false, true, 'contextual'] as const) {
    const { corpus, observations } = reserve(distinct);
    assert.equal(corpus.length, 18);
    assert.equal(new Set(observations.map((o) => o.id)).size, observations.length);
    for (const lang of ['es', 'en', 'pt']) {
      const rows = observations.filter((r) => r.lang === lang);
      for (const kind of ['literal', 'synonym', 'inflected', 'unseen'])
        assert.equal(new Set(rows.filter((r) => r.kind === kind).map((r) => r.gold)).size, 6);
      assert.equal(
        rows.filter((r) => r.gold === null).length,
        distinct === 'contextual' ? 36 : distinct ? 30 : 24,
      );
    }
  }
});
test('synonyms and inflections select the correct direction even in reversed order', () => {
  for (const [query, expected, opposite] of [
    ['Puede elevar la tarifa', 'aumentar la tarifa', 'reducir la tarifa'],
    ['The system declines the request', 'reject the request', 'accept the request'],
    ['O sistema inicia a revisão', 'começar a revisão', 'parar a revisão'],
    ['Please deactivate the relay', 'disable the relay', 'enable the relay'],
  ]) {
    assert.deepEqual(resolveAction(query, [expected, opposite]), [1]);
    assert.deepEqual(resolveAction(query, [opposite, expected]), [2]);
    assert.deepEqual(resolveAction(query, [opposite]), []);
  }
});
test('ambiguity, conflicting slots, indirect negation and compound requests abstain', () => {
  const docs = ['enable radio @ana 2029-11-05', 'activate radio @lee 2029-11-05'];
  assert.deepEqual(resolveAction('activate radio @ana', docs), [1]);
  for (const q of [
    'activate radio',
    'disable radio @ana',
    'activate radio @ana 2029-11-06',
    'activate radio @eve',
    'Avoid enabling radio @ana',
    'Please do not enable radio @ana',
    'enable and disable radio @ana',
    'activate another radio @ana',
    '"activate radio" @ana',
    'radio @ana',
    'reactivate radio @ana',
    'activate radio @ana @lee',
  ])
    assert.deepEqual(resolveAction(q, docs), []);
});
test('a gain requires every language and both classes without regression or unsafe return', () => {
  const rows = ['es', 'pt', 'en'].flatMap((lang) =>
    ['synonym', 'inflected'].map((kind) => ({
      lang,
      kind,
      gold: 1,
      results: { action: [1], fts: [], verbal: [] },
    })),
  );
  assert.equal(adjudicate(rows), 'MEASURED_GAIN');
  assert.equal(adjudicate(rows.slice(1)), 'NO_GAIN');
  for (const change of [
    { gold: null },
    { results: { action: [2], fts: [], verbal: [] } },
    { results: { action: [], fts: [1], verbal: [] } },
    { results: { action: [], fts: [], verbal: [1] } },
    { results: { action: [1, 2], fts: [], verbal: [] } },
  ])
    assert.equal(adjudicate([...rows, { ...rows[0], ...change }]), 'BLOCKED');
});

test('explicit Portuguese locative inside the object is distinct from prefix negation', () => {
  const docs = ['abrir a janela no escritório', 'fechar a janela no escritório'];
  const pt = (q: string) => localizedAction(q, 'pt', docs, ['pt', 'pt']);
  assert.deepEqual(pt('Pode abrir a janela no escritório?'), [1]);
  assert.deepEqual(pt('O sistema fecha a janela no escritório'), [2]);
  for (const q of [
    'Não abrir a janela no escritório',
    'No abrir a janela no escritório',
    'Não fechar a janela no escritório',
    'Pode não abrir a janela no escritório',
    'Pode no abrir a janela no escritório',
    'abrir a janela no escritório e fechar',
    'abrir a janela marcadorlocativo escritório',
  ])
    assert.deepEqual(pt(q), []);
  for (const lang of ['es', 'en', 'unknown', ''])
    assert.deepEqual(localizedAction(docs[0], lang, docs, ['pt', 'pt']), []);
  assert.deepEqual(localizedAction(docs[0], 'pt', docs, ['es', 'en']), []);
  assert.deepEqual(localizedAction(docs[0], 'pt', docs, []), []);
});
