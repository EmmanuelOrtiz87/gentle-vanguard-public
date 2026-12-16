import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prepareStudy } from '../../src/tools/native-paired-study.js';

test('three cases per domain, no answer key or variant in participant material', () => {
  const { prompts, rubric } = prepareStudy();
  assert.deepEqual(
    [...new Set(prompts.map((x) => x.area))].map(
      (area) => prompts.filter((x) => x.area === area).length,
    ),
    [3, 3, 3, 3],
  );
  assert.deepEqual(
    prompts.map((x) => x.id),
    rubric.map((x) => x.id),
  );
  for (const p of prompts) assert.deepEqual(Object.keys(p), ['id', 'area', 'prompt']);
});
test('balanced crossover, no results or model identifiers in blind forms', () => {
  const { schedule, grading, prompts } = prepareStudy();
  assert.equal(schedule.length, 72);
  assert.equal(new Set(grading.map((g) => g.blindId)).size, 72);
  assert.equal(schedule.filter((s, i) => i % 2 === 0 && s.variant === 'A').length, 18);
  for (const p of prompts) {
    const runs = schedule.filter((s) => s.id === p.id);
    assert.match(runs.map((s) => s.variant).join(''), /^(ABBAAB|BAABBA)$/);
    assert.deepEqual(
      runs.map((s) => s.round),
      [1, 1, 2, 2, 3, 3],
    );
  }
  for (const row of schedule) {
    const g = grading.find((x) => x.blindId === row.blindId);
    assert.ok(g && g.id === row.id);
    assert.deepEqual(Object.keys(g).sort(), [
      'answer',
      'blindId',
      'correct',
      'id',
      'omissions',
      'outOfScope',
      'verifiedSources',
    ]);
    assert.equal(g.answer, null);
    assert.equal(row.elapsedMs, null);
  }
});
