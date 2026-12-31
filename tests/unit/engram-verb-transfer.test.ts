import { test } from 'node:test';
import assert from 'node:assert/strict';
import { transferCases } from '../../src/knowledge/engram-verb-transfer.js';
import { scoreVerbSet } from '../../src/knowledge/engram-verb-lab.js';

test('X contains distinct nonliteral requests and explicit near misses in three languages', () => {
  const data = transferCases();
  const queries = data.observations.map((o) => o.query);
  assert.equal(new Set([...queries, ...data.corpus]).size, 96);
  for (const lang of ['es', 'en', 'pt']) {
    const observations = data.observations.filter((o) => o.lang === lang);
    const result = scoreVerbSet({ ...data, observations });
    assert.deepEqual(
      [
        result.positive,
        result.negative,
        result.hits,
        result.falsePositive,
        result.wrong,
        result.conflicts,
      ],
      [8, 20, 4, 0, 0, 0],
    );
  }
  assert.equal(scoreVerbSet(data).baseline, 2);
});
test('the scorer exposes false positives, wrong targets and an empty evaluation separately', () => {
  const data = transferCases();
  const first = data.observations[0];
  const score = scoreVerbSet({
    ...data,
    observations: [
      { ...first, gold: null },
      { ...first, gold: 2 },
    ],
  });
  assert.equal(score.falsePositive, 1);
  assert.equal(score.wrong, 1);
  const empty = scoreVerbSet({ ...data, observations: [] });
  assert.equal(empty.positive + empty.negative, 0);
});
