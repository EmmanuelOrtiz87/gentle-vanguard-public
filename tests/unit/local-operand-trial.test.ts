import assert from 'node:assert/strict';
import { test } from 'node:test';
import { scoreTrial } from '../../src/tools/local-operand-trial.js';

test('independent expected answers distinguish raw and assisted scores', () => {
  assert.equal(scoreTrial(0, 'direct', { sum: 42, reversed: 'guardnav', count: 8 }), false);
  assert.equal(scoreTrial(0, 'direct', { sum: 42, reversed: 'draugnav', count: 8 }), true);
  assert.equal(scoreTrial(0, 'assisted', { a: 17, b: 25, word: 'vanguard' }), true);
  assert.equal(scoreTrial(0, 'assisted', { a: 18, b: 24, word: 'vanguard' }), false);
});
test('reject nonliteral or extended payloads', () => {
  for (const o of [
    null,
    {},
    [],
    { a: '17', b: 25, word: 'vanguard' },
    { a: 17, b: 25, word: 'vanguard', cmd: 'extra' },
  ])
    assert.equal(scoreTrial(0, 'assisted', o), false);
});
