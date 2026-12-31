import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  compareVerbs,
  verbMatch,
  portugueseLocation,
} from '../../src/knowledge/engram-verb-lab.js';

test('preserve the object and decline ambiguity, unsupported languages or altered constraints', () => {
  for (const [lang, verb, title, object] of [
    ['en', 'call off', 'cancel', 'the film festival'],
    ['pt', 'feche', 'fechar', 'a porta do jardim'],
    ['es', 'prendé', 'encender', 'el ventilador'],
  ]) {
    const doc = title + ' ' + object + ' @ana 2032-02-29';
    const q = verb + ' ' + object + ' @ana 2032-02-29';
    const match = (s: string) => verbMatch(s, lang, [doc], [lang]);
    assert.deepEqual(match(q), [1]);
    for (const bad of [
      'no ' + q,
      q.replace('@ana', '@otro'),
      q.replace('29', '28'),
      q.replace(object, object + ' regional'),
      q + '!',
      q + ' and more',
    ])
      assert.deepEqual(match(bad), []);
    assert.deepEqual(verbMatch(q, lang, [doc, doc], [lang, lang]), []);
    assert.deepEqual(verbMatch(q, 'constructor', [doc], [lang]), []);
  }
});
test('distinguish Portuguese location from denial and preserve recipients and dates', () => {
  const doc = 'incluir a tarefa no sistema @sol 2031-06-15';
  const q = 'Gostaria de acrescentar a tarefa no sistema @sol 2031-06-15';
  assert.ok(portugueseLocation(q, doc));
  for (const bad of [
    'Não ' + q,
    'no ' + q,
    'Nunca ' + q,
    q.replace('sistema', 'cadastro'),
    q.replace('@sol', '@lua'),
    q.replace('15', '16'),
    q.replace('acrescentar', 'apagar'),
    q.replace('no sistema', 'não sistema'),
  ])
    assert.equal(portugueseLocation(bad, doc), false);
});
test('synthetic H and transfer suites retain precise matches', () => {
  const rows = compareVerbs();
  assert.equal(rows.length, 8);
  assert.equal(rows[0].hits, 24);
  for (const row of rows) {
    assert.ok(row.hits >= row.baseline);
    assert.equal(row.falsePositive + row.wrong + row.conflicts, 0);
  }
});
