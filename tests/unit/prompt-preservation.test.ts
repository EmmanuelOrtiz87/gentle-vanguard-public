import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compressPrompt, getConfig } from '../../src/compression/prompt-compression.ts';

const limit = getConfig().maxPreservedLines;
const table = '| A | B |\n|---|---|\n| 1 | 2 |\n| 1 | 2 |';
const fence = '```';
const long = fence + 'ts\n' + 'x()\n'.repeat(limit + 100) + fence;
for (const [name, input] of Object.entries({
  table,
  bare: 'A | B\n:--- | ---:\n1 | 2\n1 | 2',
  crlf: table.replaceAll('\n', '\r\n'),
  nested: '~~~~md\n```\n# titulo\n- uno\n- uno\n```\n~~~~',
  mixed: '```md\n# a\n- b\n- b\n```\n' + table,
  unclosed: '~~~sh\n# test\necho ok\necho ok',
  long,
  repeated: table + '\n\n' + table,
  spaced: '   ~~~sh\n  echo ok  \n  ~~~  ',
})) {
  test('preserve ' + name, () => {
    const result = compressPrompt(input, 'default', { previousTurns: [input] });
    assert.ok(result.compressed === input);
    assert.equal(result.compressedLines, input.split('\n').length);
  });
}
test('only protected material may exceed the budget', () => {
  const result = compressPrompt('before\n' + long + '\nafter');
  assert.ok(result.compressed === long);
});
test('keep both copies in order while trimming prose at the limit', () => {
  const prose = Array.from({ length: limit * 5 }, (_, i) => '# title ' + i).join('\n');
  const result = compressPrompt(
    prose + '\n' + table + '\n~~~ts\nx()\n~~~\n' + table + '\n' + prose,
  );
  assert.equal(result.compressedLines, limit);
  assert.ok(result.compressed.includes(table + '\n~~~ts\nx()\n~~~\n' + table));
});
test('ordinary pipe text is still compressed', () => {
  const input = 'alpha | beta\n'.repeat(20);
  assert.ok(compressPrompt(input).compressed.length < input.length);
});
