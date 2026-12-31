import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test, type TestContext } from 'node:test';
import { runNpxTsxSync } from '../../src/core/run-command.ts';

const script = resolve(import.meta.dirname, '../../src/review/publication-gates.ts');

function fixture(t: TestContext) {
  // The CLI resolves both configuration and receipts from cwd. Never use the developer's approvals.
  const cwd = mkdtempSync(join(tmpdir(), 'gv-publication-test-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const target = 'fixture.txt';
  const write = (content: string) => writeFileSync(join(cwd, target), content);
  const run = (...args: string[]) => runNpxTsxSync(script, args, { cwd, timeout: 30_000 });
  function approve(...args: string[]) {
    const result = run(
      '--approve',
      target,
      '--quiet',
      '--by',
      'fixture',
      '--reason',
      'test',
      ...args,
    );
    assert.equal(result.status, 0, result.stderr);
  }
  function check(status: string) {
    const result = run('--check', target);
    assert.match(result.stdout, new RegExp('Status: ' + status + '\\b'), result.stderr);
    assert.equal(result.status, status === 'open' ? 0 : 1, result.stdout);
  }
  return {
    write,
    approve,
    check,
    preview: () => run('--check', target, '--dry-run'),
    revoke: () => run('--revoke', target, '--quiet'),
  };
}

test('publication check fails without approval and after revocation', (t) => {
  const { write, approve, check, revoke } = fixture(t);
  write('original');
  check('closed');
  approve();
  check('open');
  assert.equal(revoke().status, 0);
  check('closed');
});

test('a same-size edit invalidates the approval even across separate CLI processes', (t) => {
  const { write, approve, check } = fixture(t);
  write('before');
  approve();
  check('open');
  write('change');
  check('stale');
  check('closed');
});

test('expired publication approval blocks the command', (t) => {
  const { write, approve, check } = fixture(t);
  write('draft');
  approve('--ttl', '0');
  check('expired');
});

test('two missing-file markers cannot authorize a nonexistent target', (t) => {
  const { approve, check } = fixture(t);
  approve();
  check('stale');
});

test('a preview does not report a verified check or consume a changed approval', (t) => {
  const { write, approve, check, preview } = fixture(t);
  write('draft');
  approve();
  write('edited');
  const result = preview();
  assert.match(result.stdout, /DRY-RUN/);
  assert.equal(result.status, 1);
  check('stale');
});
