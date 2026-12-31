import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cases, matches } from '../../src/tools/local-operand-validation.js';
test('exact operands including accents and signs', () => {
  assert.equal(cases.length, 12);
  for (const c of cases) {
    const [a, b, word] = c;
    assert.ok(matches({ a, b, word }, c));
    for (const bad of [
      { a, b, word, extra: true },
      { a: String(a), b, word },
      { a: a + 1, b, word },
      { a, b, word: word + 'x' },
    ])
      assert.equal(matches(bad, c), false);
  }
  assert.equal(matches({ a: -9, b: 17, word: 'cafe' }, cases[0]), false);
});
