import assert from 'node:assert/strict';
import { test } from 'node:test';
import { auditTrial } from '../../scripts/khorall/check-trial.js';

const first = { id: 1, message: 'a', answer: 'Titular [A]', supported: true, resolved: true };
const second = { ...first, id: 2, message: 'b', answer: 'Pedir confirmación [E]' };
const run = (...results: unknown[]) => auditTrial({ expected: ['A', 'E'], baseline: [1], results });

test('ni la cobertura parcial ni la falta de revisión permiten comparar', () => {
  assert.equal(run(first).verdict, 'INCONCLUSIVE');
  assert.equal(run(first, { ...second, supported: null }).verdict, 'INCONCLUSIVE');
  assert.equal(run(first, second).verdict, 'REVIEW');
});
test('la regresión semántica se distingue del control de formato', () => {
  assert.deepEqual(run({ ...first, resolved: false }, second).regressions, [1]);
  for (const answer of ['[E] [D]', '[E, A]', 'sin cita', 'x '.repeat(60) + '[E]']) {
    const report = run(first, { ...second, answer });
    assert.equal(report.verdict, 'HOLD');
    assert.deepEqual(report.formatErrors, [2]);
  }
});
test('rechaza duplicados y casos ajenos al ensayo', () => {
  assert.throws(() => run(first, first));
  assert.throws(() => run(first, { ...second, message: 'a' }));
  assert.throws(() => run({ ...second, id: 3 }));
});
test('la puntuación forma parte del texto protegido', () => {
  const audit = (answer: string) =>
    auditTrial({
      expected: ['A'],
      baseline: [],
      results: [{ ...first, answer }],
      protectedText: { 1: 'Solo el titular.' },
    });
  assert.equal(audit('«Solo el titular.» [A]').verdict, 'REVIEW');
  assert.equal(audit('«Solo el titular». [A]').verdict, 'HOLD');
});
