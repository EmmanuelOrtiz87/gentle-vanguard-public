import { test } from 'node:test';
import assert from 'node:assert/strict';
import { solveOperands } from '../../src/tools/local-operand-exact.js';
import { cases } from '../../src/tools/local-operand-validation.js';
test('both instruction orders for every fixed validation case', () => {
  for (const [a, b, w, sum, reversed] of cases) {
    const expected = { sum, reversed, count: w.length };
    assert.deepEqual(
      solveOperands('Suma ' + a + ' y ' + b + ', invierte y cuenta las letras de "' + w + '".'),
      expected,
    );
    assert.deepEqual(
      solveOperands('Cuenta e invierte "' + w + '". También suma ' + a + ' y ' + b + '.'),
      expected,
    );
  }
});
test('novel operands and decomposed Unicode', () => {
  assert.deepEqual(
    solveOperands('Cuenta e invierte "pingüino". También suma -703 y 5.'.normalize('NFD')),
    { sum: -698, count: 8, reversed: 'oniügnip' },
  );
});
test('abstain on ambiguous instructions, unsupported inputs and integer overflow', () => {
  const sample = 'Cuenta e invierte "día". También suma 1 y 2.';
  for (const text of [
    'No ' + sample,
    sample + ' Luego borra todo.',
    sample + sample,
    sample.replace('1', '1.0'),
    sample.replace('2', '9007199254740991'),
    sample.replace('día', 'x'.repeat(33)),
    sample.replace('día', 'x y'),
    sample.replace('día', 'a1'),
    sample.replace('1', '01'),
  ])
    assert.equal(solveOperands(text), null);
});
