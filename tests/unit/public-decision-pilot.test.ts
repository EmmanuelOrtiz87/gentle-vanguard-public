import assert from 'node:assert/strict';
import { test } from 'node:test';
import { publicCases } from '../../src/tools/public-decision-cases.js';
import { attemptedBatches, batch, decode } from '../../src/tools/public-decision-pilot.js';

test('six public families, five independent origins each and ten held out', () => {
  assert.equal(new Set(publicCases.map((c) => c.commit)).size, 30);
  assert.equal(publicCases.filter((c) => c.reserved).length, 10);
  const families = new Set(publicCases.map((c) => c.family));
  assert.equal(families.size, 6);
  for (const f of families) assert.equal(publicCases.filter((c) => c.family === f).length, 5);
  for (let i = 0; i < 30; i += 5) {
    const rows = batch(i);
    assert.equal(new Set(publicCases.slice(i, i + 5).map((c) => c.reserved)).size, 1);
    for (const value of ['A', 'B']) {
      const other = value === 'A' ? 'B' : 'A';
      const raw = Object.fromEntries(rows.map((r) => [r.key, r.flip ? other : value]));
      assert.deepEqual(decode(i, JSON.stringify(raw)), Array(5).fill(value));
    }
    for (const row of rows) assert.deepEqual(Object.keys(row), ['key', 'flip', 'line']);
  }
  assert.throws(() => batch(19));
  assert.throws(() => decode(0, '{}'));
  assert.throws(() => decode(0, '{"one":"C","two":"A","three":"B","four":"A","five":"A"}'));
});

test('time outs and interrupted batches count, memory skips do not', () => {
  const rows = ['verified', 'stopped', 'started', 'memory'].map((state, i) =>
    JSON.stringify({ state, model: 'qwen2.5-coder:7b', client: 'compatible', start: i * 5 }),
  );
  assert.deepEqual([...attemptedBatches(rows.join('\n'))], ['1-0', '1-5', '1-10']);
  assert.throws(() => attemptedBatches(rows[0] + '\n{'));
  assert.throws(() => attemptedBatches('{}'));
});
