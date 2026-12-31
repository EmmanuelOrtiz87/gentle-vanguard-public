import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateRetrieval, multilingual } from '../../src/knowledge/engram-lab.js';
import { gradeRetrieval } from '../../src/retrieval/retrieval-grader.js';

// I2: a perfect aggregate must not mask a disabled language, missing labels or a dropped answer.
test('retrieval keeps its confusion matrix across answer positions and rejects incomplete grading', () => {
  const mixed = multilingual.filter((row) => row.chunks.length === 3);
  assert.equal(mixed.length, 6);
  const samples = mixed.flatMap(({ query, chunks, expected }) =>
    [0, 1, 2].map((offset) => ({
      query,
      chunks: chunks.slice(offset).concat(chunks.slice(0, offset)),
      expected: expected.slice(offset).concat(expected.slice(0, offset)),
    })),
  );
  assert.deepEqual(evaluateRetrieval(samples), {
    status: 'PASS',
    tp: 18,
    tn: 36,
    fp: 0,
    fn: 0,
    precision: 1,
    recall: 1,
  });
  for (const fault of ['drop', 'reorder']) {
    assert.throws(
      () =>
        evaluateRetrieval(samples, (query, chunks) => {
          const result = gradeRetrieval(query, chunks);
          if (fault === 'drop') result.chunks.pop();
          else result.chunks.reverse();
          return result;
        }),
      /Missing or unordered grades/,
    );
  }
});
test('a missed relevant chunk reduces recall even with perfect precision', () => {
  const failed = evaluateRetrieval(multilingual, (query, chunks) => {
    const result = gradeRetrieval(query, chunks);
    if (query === 'refresh token expiry' && chunks.length === 3)
      for (const c of result.chunks) c.relevant = false;
    return result;
  });
  assert.deepEqual(failed, {
    status: 'REGRESSION',
    tp: 11,
    tn: 24,
    fp: 0,
    fn: 1,
    precision: 1,
    recall: 11 / 12,
  });
});
test('a single class cannot certify the evaluator', () => {
  for (const expected of [true, false]) {
    const only = multilingual.filter((row) => row.expected.every((label) => label === expected));
    assert.ok(only.length > 0);
    const result = evaluateRetrieval(only);
    assert.equal(result.status, 'INCONCLUSIVE');
    if (!expected) assert.equal(result.recall, null);
  }
});
