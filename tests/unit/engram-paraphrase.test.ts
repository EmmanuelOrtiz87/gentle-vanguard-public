import { createHash } from 'node:crypto';
import { sameEndpoint } from '../../src/knowledge/engram-audio-lab.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  sameConstraints,
  independentTransfer,
  consensus,
  decode,
  independentSample,
  freeHoldout,
  lexicalMatch,
  transferSample,
} from '../../src/knowledge/engram-paraphrase-lab.js';
test('U/V/W freeze the independent recipient, date and quantity probes before tuning', () => {
  const samples = (['U', 'V', 'W'] as const).map((k) => [k, independentTransfer(k)] as const);
  assert.equal(
    createHash('sha256')
      .update(JSON.stringify(samples, null, 2))
      .digest('hex'),
    '9c713400781ae35758d3cab4be276efed6ac6cda54ec68c568ca438ca7a6857a',
  );
  for (const [, sample] of samples) {
    assert.deepEqual(sample.labels, ['es', 'es', 'en', 'en', 'pt', 'pt']);
    sample.observations.forEach(({ lang, query, gold }, i) => {
      const doc = sample.corpus[Math.floor(i / 2)];
      assert.equal(sameConstraints(query, doc, lang), gold !== null, query);
      assert.equal(sameConstraints(doc, query, lang), gold !== null, doc);
    });
  }
});
test('missing constraints and conflicting quantities cannot reach the selector', async () => {
  for (const [lang, q, d] of [
    ['pt', 'adquirir doze maçãs', 'comprar meia dúzia de maçãs'],
    ['es', 'mandar la copia', 'enviar el duplicado a @ana'],
    ['en', 'book a table', 'reserve a table for 2032-02-29'],
    ['en', 'book two rooms for three nights', 'reserve three rooms for two nights'],
    ['es', 'comprar tres cajas', 'pedir cajas'],
    ['es', 'comprar dos pares de guantes', 'pedir dos guantes'],
    ['en', 'buy two pairs of gloves', 'order two gloves'],
    ['pt', 'comprar dois pares de luvas', 'pedir duas luvas'],
    ['es', 'comprar trece manzanas', 'pedir catorce manzanas'],
    ['es', 'pedir dos docenas de huevos', 'comprar dos huevos'],
    ['pt', 'adquirir duas dúzias de ovos', 'pedir dois ovos'],
    ['en', 'order twenty apples', 'purchase thirty apples'],
    ['en', 'order one apple', 'buy thirteen apples'],
    ['pt', 'não reservar no dia 2031-02-28', 'agendar em 2031-02-28'],
    ['en', 'order half a dozen apples', 'buy twelve apples'],
  ]) {
    assert.deepEqual(await consensus(q, lang, [d], [lang], async () => assert.fail(q)), []);
  }
});
test('two orders must choose the same document, not the same position', async () => {
  const { corpus, labels, observations } = independentSample();
  const query = observations[0].query;
  assert.deepEqual(await consensus(query, 'es', corpus, labels, async () => 1), []);
  assert.deepEqual(
    await consensus(query, 'es', corpus, labels, async (_, d) => d.indexOf(corpus[0]) + 1),
    [1],
  );
});
test('known object with extra constraint, wrong metadata or negation never reach model', async () => {
  const { corpus, labels, observations } = independentSample();
  const q = observations[0].query;
  for (const s of [
    q.replace('@sol', '@otro'),
    q.replace('2031', '2032'),
    'Nunca ' + q,
    'Si llueve, ' + q,
    'abrir la puerta del garaje trasero',
  ]) {
    assert.deepEqual(await consensus(s, 'es', corpus, labels, async () => assert.fail()), []);
  }
});
test('strict JSON, option bounds and disjoint holdout titles', () => {
  assert.equal(decode('{"choice":0}', 4), 0);
  for (const raw of [
    '{"choice":-1}',
    '{"choice":5}',
    '{"choice":0,"note":1}',
    '{"choice":0.5}',
    '{}',
  ])
    assert.throws(() => decode(raw, 4));
  const a = independentSample(),
    b = independentSample(true);
  assert.equal(b.corpus.length, 6);
  assert.ok(b.corpus.every((x) => !a.corpus.includes(x)));
});

test('workplace holdout is balanced, distinct and aligned by language', () => {
  const k = independentSample('K');
  const previous = [...independentSample().corpus, ...independentSample(true).corpus];
  assert.equal(new Set(k.observations.map((x) => x.query)).size, 21);
  assert.ok(k.corpus.every((x) => !previous.includes(x)));
  for (const lang of ['es', 'en', 'pt']) {
    const rows = k.observations.filter((x) => x.lang === lang);
    assert.equal(rows.filter((x) => x.gold === null).length, 5);
    assert.deepEqual(
      rows.flatMap((x) => (x.gold === null ? [] : [x.gold])),
      k.labels.flatMap((l, i) => (l === lang ? [i + 1] : [])),
    );
  }
});

test('input and output cannot substitute each other even with identical model votes', async () => {
  for (const pair of [
    ['micrófono', 'parlantes'],
    ['mic', 'speakers'],
    ['microfone', 'alto-falantes'],
    ['entrada de áudio', 'saída de áudio'],
  ]) {
    const [a, b] = pair;
    assert.ok(sameEndpoint(a, 'audio input'));
    assert.ok(sameEndpoint(b, 'audio output'));
    for (const x of [b, a + ' ' + b, 'audio']) {
      assert.ok(!sameEndpoint(a, x));
      assert.ok(!sameEndpoint(x, a));
    }
  }
  for (const set of ['K', 'L'] as const) {
    const { observations, labels, corpus } = independentSample(set);
    for (const i of set === 'K' ? [9] : [2, 9, 16]) {
      const { query, lang } = observations[i];
      assert.deepEqual(await consensus(query, lang, corpus, labels, async () => assert.fail()), []);
    }
  }
});

test('non-audio senses preserve explicit devices and metadata', () => {
  for (const [a, b] of [
    ['guest speaker', 'presenter'],
    ['pasaje de micro', 'billete de autobús'],
    ['asiento en el micro', 'plaza en el autobús'],
  ]) {
    assert.ok(sameEndpoint(a, b));
    assert.ok(!sameEndpoint(a + ' microphone', b));
    assert.ok(!sameEndpoint(a + ' speakers', b));
  }
  for (const group of ['M', 'N'] as const) {
    const sample = independentSample(group);
    assert.equal(sample.observations.filter((x) => x.gold === null).length, 15);
    assert.deepEqual(
      sample.observations.flatMap((x) => (x.gold ? [x.gold] : [])),
      [1, 2, 3, 4, 5, 6],
    );
  }
});

test('free holdout has balanced blind cases without template metadata', () => {
  const { observations, labels } = freeHoldout();
  assert.equal(new Set(observations.map((x) => x.query)).size, 12);
  for (const lang of ['es', 'en', 'pt']) {
    const rows = observations.filter((x) => x.lang === lang);
    assert.equal(rows.length, 4);
    assert.equal(rows.filter((x) => x.gold === null).length, 2);
    for (const row of rows) {
      assert.doesNotMatch(row.query, /@|2031/);
      if (row.gold) assert.equal(labels[row.gold - 1], lang);
    }
  }
});

test('lexical matches keep conditions, object, negation, scope, dates and uniqueness', () => {
  for (const { labels, corpus, observations } of [transferSample(), freeHoldout()]) {
    for (const { query, lang, gold } of observations) {
      const ids = lexicalMatch(query, lang, corpus, labels);
      if (gold === null) assert.deepEqual(ids, []);
      else if (ids.length) assert.deepEqual(ids, [gold]);
    }
  }
  const doc = 'cancel the seminar';
  const match = (q: string) => lexicalMatch(q, 'en', [doc], ['en']);
  assert.deepEqual(match('call off the seminar'), [1]);
  for (const q of [
    'do not call off the seminar',
    'call off the seminar dinner',
    'call off the seminar if late',
    'call off the seminar @sol',
    'call off the seminar 2032-01-01',
  ])
    assert.deepEqual(match(q), []);
  assert.deepEqual(lexicalMatch('call off the seminar', 'en', [doc, doc], ['en', 'en']), []);
  assert.deepEqual(
    lexicalMatch('desative as caixas de som', 'pt', ['desligar os alto-falantes'], ['pt']),
    [1],
  );
  assert.deepEqual(
    lexicalMatch('anular el viaje en micro', 'es', ['cancelar el viaje en autobús'], ['es']),
    [1],
  );
});

test('independent Q and R retain the evaluated corpus, queries and labels', () => {
  const samples = (['Q', 'R'] as const).map((k) => [k, independentTransfer(k)] as const);
  assert.equal(
    createHash('sha256')
      .update(JSON.stringify(samples, null, 2))
      .digest('hex'),
    'a2813689bca7bf4e1ea9c95fbd6e2fdeff7060710d2f6697390b62cb0ee8a2e8',
  );
  for (const [, sample] of samples)
    for (const { query, lang, gold } of sample.observations) {
      const ids = lexicalMatch(query, lang, sample.corpus, sample.labels);
      if (ids.length) assert.deepEqual(ids, [gold]);
    }
});

test('independent S and T retain the evaluated corpus, queries and labels', () => {
  const samples = (['S', 'T'] as const).map((k) => [k, independentTransfer(k)] as const);
  assert.equal(
    createHash('sha256')
      .update(JSON.stringify(samples, null, 2))
      .digest('hex'),
    '52a535e7de33a2adc55b396ea683a9a9be803dd23d230183d13e9dae94c27911',
  );
  for (const [, sample] of samples)
    for (const { query, lang, gold } of sample.observations) {
      const ids = lexicalMatch(query, lang, sample.corpus, sample.labels);
      if (ids.length) assert.deepEqual(ids, [gold]);
    }
});
