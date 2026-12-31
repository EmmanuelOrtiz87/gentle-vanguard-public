import test from 'node:test';
import assert from 'node:assert/strict';
import { compareRules } from '../../src/knowledge/engram-phrase-lab.js';
import { phraseReserve, phraseLocales } from '../../src/knowledge/engram-phrase-reserve.js';
import { reserve, locales } from '../../src/knowledge/engram-action-reserve.js';
import { phraseAction } from '../../src/knowledge/engram-phrases.js';

for (const split of [false, true, 'contextual'] as const)
  test('preserves literal controls and improves known requests ' + String(split), () => {
    const { baseline, phrases } = compareRules(reserve(split), locales(split));
    assert.equal(baseline.hits, 54);
    assert.ok(phrases.hits > baseline.hits);
    assert.equal(phrases.wrong + phrases.falsePositive, 0);
  });
test('H: labels, qualifiers and exact object survive request expansion', () => {
  const { phrases } = compareRules(phraseReserve(), phraseLocales);
  assert.equal(phrases.positive, 36);
  assert.equal(phrases.negative, 72);
  assert.equal(phrases.hits - phrases.free, 24);
  assert.equal(phrases.falsePositive + phrases.wrong, 0);
});
test('ambiguous, conditional, negative and foreign requests abstain', () => {
  const doc = 'enable the window sensor';
  for (const q of [
    'please do not switch on the window sensor',
    'if safe switch on the window sensor',
    'switch on the other window sensor',
    'switch on the window sensor @alex',
  ])
    assert.deepEqual(phraseAction(q, 'en', [doc], ['en']), []);
  assert.deepEqual(phraseAction('switch on the window sensor', 'es', [doc], ['en']), []);
  assert.deepEqual(phraseAction('switch on the window sensor', 'en', [doc, doc], ['en', 'en']), []);
});
