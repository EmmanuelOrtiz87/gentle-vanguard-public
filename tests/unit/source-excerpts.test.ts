import test from 'node:test';
import { itPrivate } from './workspace-scope.js';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { recoveryHint } from '../../src/compression/recovery-hook.js';
import {
  sourceExcerpt,
  locateLines,
  matchingLines,
  printExcerpt,
} from '../../src/compression/source-excerpts.js';

itPrivate('Codex registers the recovery hook for compact sessions', () => {
  const config = JSON.parse(readFileSync('.codex/hooks.json', 'utf8'));
  const entry = config.hooks.SessionStart.find(
    (item: { matcher: string }) => item.matcher === '^compact$',
  );
  for (const command of [entry.hooks[0].command, entry.hooks[0].command_windows])
    assert.match(command, /src\/compression\/recovery-hook\.ts/);
});

test('only a compact SessionStart offers the bounded reader, without echoing event data', () => {
  const event = { hook_event_name: 'SessionStart', source: 'compact', cwd: 'private' };
  const hint = recoveryHint(event)!;
  assert.match(hint, /optimize:output -- --recover --file/);
  assert.doesNotMatch(hint, /private/);
  for (const source of ['startup', 'resume', 'clear', 'fork', 'compact-other'])
    assert.equal(recoveryHint({ ...event, source }), undefined);
  assert.equal(recoveryHint({ ...event, hook_event_name: 'PostToolUse' }), undefined);
});

test('recovery defaults apply to matches and ranges, preserving cursors and ordinary reads', (t) => {
  const file = 'src/compression/source-excerpts.ts';
  const source = readFileSync(file, 'utf8');
  const output = t.mock.method(console, 'log', () => {});
  const run = (...args: string[]) => {
    printExcerpt(['--file', file, ...args]);
    return String(output.mock.calls.at(-1)!.arguments[0]);
  };
  const match = 'export function printExcerpt';
  const page = JSON.parse(run('--recover', '--locate', match, '--json'));
  assert.deepEqual(page, {
    ...matchingLines(source, match, 1, 40, 2, 2048),
    recovery: 'GV-read/1',
  });
  assert.equal(run('--recover', '--locate', 'no such literal in source'), '0 matches');
  const range = JSON.parse(run('--recover', '--lines', '1:100', '--max-lines', '100', '--json'));
  assert.ok(range.next && Buffer.byteLength(range.lines.join('\n')) <= 2048);
  assert.deepEqual(range.lines, sourceExcerpt(source, '1:100', 100, 2048).lines);
  assert.match(run('--recover', '--lines', range.next), /^GV-read\/1\n/);
  assert.match(
    run('--recover', '--locate', match, '--around', '0'),
    /^GV-read\/1\n\d+:export function printExcerpt/,
  );
  assert.doesNotMatch(run('--lines', '1'), /GV-read/);
  assert.throws(() => run('--recover', '--lines', '1', '--source-bytes', '1'), /requires/);
});

test('source budgets count UTF-8, delimiters and numbers and never skip a long line', () => {
  const text = 'á\r\n🙂\r\nx\r\ns\r\nz';
  const first = sourceExcerpt(text, '1:2,2:3,5', 40, 10);
  assert.deepEqual(first, { lines: ['1:á'], next: '2:2,3:3,5:5' });
  assert.deepEqual(sourceExcerpt(text, first.next!, 40, 10), {
    lines: ['2:🙂', '3:x'],
    next: '5:5',
  });
  assert.throws(() => sourceExcerpt(text, '2', 40, 5), /Line 2 requires --source-bytes 6/);
  assert.throws(() => matchingLines(text, 'x', 1, 3, 1, 0), /positive/);
  assert.throws(
    () => printExcerpt(['--file', 'missing', '--locate', 'x', '--source-bytes', '5']),
    /requires/,
  );
});

test('byte-limited context pages reconstruct the exact union of neighborhoods', () => {
  const text = 'a\nhit\nhit\n🙂\nmore\nhit\nlast';
  for (const budget of [6, 8, 9, 12, 20, 100]) {
    const lines: string[] = [];
    let from: number | null = 1;
    while (from !== null) {
      const page = matchingLines(text, 'hit', from, 3, 1, budget);
      assert.ok(Buffer.byteLength(page.lines.join('\n')) <= budget);
      assert.ok(page.next === null || page.next > from);
      lines.push(...page.lines);
      from = page.next;
    }
    assert.deepEqual(lines, matchingLines(text, 'hit', 1, 40, 1).lines);
  }
});

test('context merges overlaps and resumes within a neighborhood without duplicate lines', () => {
  const text = 'before\r\nhit\r\nhit\r\nafter\r\nskip\r\nlast\r\nhit\r\n';
  const expected = ['1:before', '2:hit', '3:hit', '4:after', '6:last', '7:hit'];
  for (const limit of [1, 2, 3, 5, 10]) {
    const lines: string[] = [];
    let cursor: number | null = 1;
    while (cursor !== null) {
      const page = matchingLines(text, 'hit', cursor, limit, 1);
      lines.push(...page.lines);
      assert.ok(page.next === null || page.next > cursor);
      cursor = page.next;
    }
    assert.deepEqual(lines, expected);
  }
  assert.throws(() => matchingLines(text, 'hit', 1, 3, -1));
  assert.throws(
    () => printExcerpt(['--file', 'missing', '--locate', 'hit', '--around', '2']),
    /requires --show/,
  );
});

test('one read shows the same literal hits and resumes at the next matching line', () => {
  const source = '🙂 a a\r\nb\r\n a\r\nc\r\na';
  const first = matchingLines(source, 'a', 1, 2);
  assert.deepEqual(first, { lines: ['1:🙂 a a', '3: a'], next: 5 });
  assert.deepEqual(matchingLines(source, 'a', first.next!, 2), { lines: ['5:a'], next: null });
  assert.deepEqual(matchingLines(source, 'A'), { lines: [], next: null });
  assert.throws(() => printExcerpt(['--file', 'a', '--lines', '1', '--show']), /requires --locate/);
});

test('merges overlapping ranges once in source order without altering code or blanks', () => {
  assert.deepEqual(sourceExcerpt('a\r\n  x();\r\n\r\n🙂\r\n', '4,2:3,2,3:4'), {
    lines: ['2:  x();', '3:', '4:🙂'],
    next: null,
  });
});
test('continuation covers the remaining union without gaps', () => {
  const text = 'a\nb\nc\nd\ne\nf';
  const first = sourceExcerpt(text, '1:3,2:4,6', 2);
  assert.deepEqual(first.lines, ['1:a', '2:b']);
  assert.ok(first.next);
  assert.deepEqual(sourceExcerpt(text, first.next), { lines: ['3:c', '4:d', '6:f'], next: null });
});
test('invalid selections fail without falling back to a full file', () => {
  for (const range of ['', '0', '1:0', '2:1', '-1', '1:3', '1,', '1.5'])
    assert.throws(() => sourceExcerpt('a\nb\n', range));
  for (const limit of [0, -1, NaN, 1.2]) assert.throws(() => sourceExcerpt('a', '1', limit));
});
test('literal location preserves all matching line numbers with no repeats across pages', () => {
  const text = '.* .*\r\nother\r\n.*\r\nmore\r\n.*';
  const page = locateLines(text, '.*', 1, 2);
  assert.deepEqual(page, { hits: [1, 3], next: 5 });
  assert.deepEqual(locateLines(text, '.*', page.next!, 2), { hits: [5], next: null });
  assert.deepEqual(sourceExcerpt(text, page.hits.join(',')).lines, ['1:.* .*', '3:.*']);
  assert.deepEqual(locateLines(text, 'OTHER'), { hits: [], next: null });
});
test('rejects ambiguous literals and invalid cursors', () => {
  for (const needle of ['', 'one\ntwo', '\r']) assert.throws(() => locateLines('a', needle));
  assert.throws(() => locateLines('a', 'a', 0));
  assert.throws(() => locateLines('a', 'a', 1, NaN));
});
