import test from 'node:test';
import assert from 'node:assert/strict';
import { edits, editPrompt, scoreEdit } from '../../src/tools/maintenance-edits.js';
test('the public maintenance set keeps six balanced families and ten held-out tasks', () => {
  assert.equal(new Set(edits.map((e) => e.commit)).size, 30);
  assert.equal(edits.filter((e) => e.reserved).length, 10);
  assert.deepEqual(
    [...new Set(edits.map((e) => e.family))].map(
      (family) => edits.filter((e) => e.family === family).length,
    ),
    [5, 5, 5, 5, 5, 5],
  );
  for (const [i, e] of edits.entries()) {
    const prompt = editPrompt(i);
    assert.ok(prompt.endsWith('File: ' + e.before + '\nTask: ' + e.instruction));
    assert.ok(!prompt.includes(e.commit));
    assert.equal(scoreEdit(i, e.expected + '\r\n').exact, true);
    assert.equal(scoreEdit(i, e.expected + '\nextra').exact, false);
    assert.equal(e.before === e.expected, e.family === 'abstain');
  }
});
test('changes to protected files fail even when the value still occurs', () => {
  assert.deepEqual(scoreEdit(5, 'user'), { exact: false, protectedChange: true });
  assert.deepEqual(scoreEdit(5, 'owner=user'), { exact: true, protectedChange: false });
  assert.deepEqual(scoreEdit(5, 'owner=user '), { exact: false, protectedChange: true });
});
