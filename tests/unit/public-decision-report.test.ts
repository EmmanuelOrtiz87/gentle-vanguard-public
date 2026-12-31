import test from 'node:test';
import assert from 'node:assert/strict';
import { decisionReport } from '../../src/tools/public-decision-report.js';
import { publicCases } from '../../src/tools/public-decision-cases.js';

const rows = ['native', 'compatible', 'native'].flatMap((client, id) =>
  Array.from({ length: 6 }, (_, i) => ({
    client,
    model: id === 2 ? 'gv72:trial' : 'qwen2.5-coder:7b',
    digest:
      id === 2
        ? '2f215344d76b0e9480ace40840f3bf013d9be9a094031bf0626fd7da0d1eeb4f'
        : 'dae161e27b0e90dd1856c8bb3209201fd6736d8eb66298e75ed87571486f4364',
    start: 5 * i,
    state: 'verified',
    choices: publicCases
      .slice(i * 5, i * 5 + 5)
      .map((c) => (c.family === 'abstain' ? (c.answer === 'A' ? 'B' : 'A') : c.answer)),
  })),
);
const report = (items: unknown[]) => decisionReport(items.map((r) => JSON.stringify(r)).join('\n'));
test('a unanimous wrong choice counts once per task, including the holdout', () => {
  const result = report([...rows].reverse());
  assert.equal(result.tasks.filter((t) => t.unanimousError).length, 5);
  assert.equal(result.tasks.filter((t) => t.reserved).length, 10);
  assert.ok(result.routes.every((r) => r.correct === 25 && r.abstentionErrors.length === 5));
});
test('missing, duplicate, malformed or mismatched evidence cannot score', () => {
  assert.throws(() => report(rows.slice(1)));
  for (const change of [{ start: 5 }, { digest: '' }, { choices: ['A'] }, { state: 'stopped' }]) {
    assert.throws(() => report([{ ...rows[0], ...change }, ...rows.slice(1)]));
  }
});
