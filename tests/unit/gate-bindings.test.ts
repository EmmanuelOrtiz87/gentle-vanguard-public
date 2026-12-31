import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { gateBindings, boundIds } from '../../src/tools/gate-bindings.js';

const read = (file: string) => readFileSync(file, 'utf8');
const gates = JSON.parse(read('config/quality-gates.json')).gates;
const ci = 'ci-format',
  hook = 'pre-commit-format',
  build = 'dashboard-ci-build',
  lint = 'dashboard-ci-lint',
  owasp = 'pre-push-owasp-agentic-2026';
const composite = 'src/git/prepush-gate.ts';
test('five real bindings are distinct and mandatory', () => {
  const bindings = gateBindings('.', gates);
  assert.equal(bindings.size, 5);
  for (const id of boundIds) {
    assert.equal(bindings.get(id)?.length, 1, id);
    assert.deepEqual(
      gateBindings(
        '.',
        gates.filter((g: { id: string }) => g.id !== id),
      ).get(id),
      [],
    );
  }
});
const cases: [string, string, string, string[]][] = [
  [
    '.github/workflows/ci.yml',
    'uses: ./.github/workflows/reusable-lint.yml',
    'uses: ./other.yml',
    [ci],
  ],
  [
    '.github/workflows/reusable-lint.yml',
    '- run: pnpm format:check',
    '- run: echo pnpm format:check',
    [ci],
  ],
  [
    '.github/workflows/reusable-lint.yml',
    '- run: pnpm format:check',
    '- run: pnpm format:check\n        if: false',
    [ci],
  ],
  ['.lefthook.yml', 'format-check:', 'other-check:', [hook]],
  ['src/hooks/format-check-hook.ts', 'prettier.check(file.staged, options)', 'true', [hook]],
  ['.lefthook.yml', 'prepush-gate:', 'other-check:', [build, lint, owasp]],
  [composite, "name: 'dashboard-build'", "name: 'other'", [build]],
  [composite, "args: ['run', 'dashboard:lint']", "args: ['run','lint']", [lint]],
  [composite, "name: 'owasp-agentic'", "name: 'none'", [owasp]],
  [composite, 'await runChecks(parallelChecks)', '[]', [build, lint, owasp]],
  [
    composite,
    "check.name !== 'perf-baseline',",
    "check.name !== 'perf-baseline' && check.name !== 'dashboard-build',",
    [build, lint, owasp],
  ],
  [composite, "nonBlocking.add('stack-audit-apps')", "nonBlocking.add('dashboard-build')", [build]],
  [
    'src/security/owasp/owasp-agentic-top10.ts',
    'process.exit(report.strictPass ? 0 : 1);',
    '// process.exit(report.strictPass ? 0 : 1);',
    [owasp],
  ],
  ['package.json', '--agentic --strict', '--agentic', [owasp]],
  ['apps/web-dashboard/package.json', 'tsc && vite build', 'echo tsc && vite build', [build]],
  ['config/declarations.json', '"command": "dashboard:lint"', '"command": "lint"', [lint]],
];
for (const [path, from, to, lost] of cases) {
  test('reject broken binding in ' + path + ' ' + from + ' → ' + to, () => {
    const src = read(path);
    assert.ok(src.includes(from));
    const result = gateBindings('.', gates, (file) =>
      file === path ? src.replace(from, to) : read(file),
    );
    assert.deepEqual(
      [...result].filter(([, refs]) => !refs.length).map(([id]) => id),
      lost,
    );
  });
}

test('missing workflow loses its only binding', () => {
  const result = gateBindings('.', gates, (p) => (p.endsWith('/ci.yml') ? '' : read(p)));
  assert.deepEqual(result.get(ci), []);
  assert.equal(result.get(hook)?.length, 1);
});
