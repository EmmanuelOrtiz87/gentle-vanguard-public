import assert from 'node:assert/strict';
import { test } from 'node:test';
import { auditContext, reviewInstructions } from '../../src/eval/rules-audit.js';

test('review links exact commands across files and separates declarations from execution', () => {
  const review = reviewInstructions(
    {
      first:
        'Siempre usar `npm run check`\nDebe ejecutar `npm run check`\n`npm run build` y `npm run gone`\n`rules/missing.md` v1.0\n`lint-gate` `off-gate`',
      second:
        'Nunca ejecutar `npm run check`\n```sh\n`npm run ignored`\n```\n`npm run check -- --write`',
    },
    {
      scripts: new Set(['check', 'build']),
      exists: () => false,
      gates: new Map([
        ['lint-gate', { executor: 'local', enforced: true }],
        ['off-gate', { executor: 'none', enforced: true }],
      ]),
    },
  );
  assert.deepEqual(review.map((row) => row.kind).sort(), [
    'check-enforcement',
    'gate-declared',
    'missing-path',
    'missing-script',
    'possible-conflict',
    'repeated-directive',
    'skill-candidate',
    'version-reference',
  ]);
  assert.equal(review.find((row) => row.kind === 'possible-conflict')?.previous, 'first:2');
});

test('mide solo entradas permanentes, normaliza CRLF y señala repeticiones y ausencias', () => {
  const bullet = '- ' + 'criterio '.repeat(15);
  const body = '# GV\n## Uno\n' + bullet + '\n## Dos\n' + bullet + '\n- breve';
  const report = auditContext({ base: body.replaceAll('\n', '\r\n'), skill: body, empty: ' ' }, [
    'base',
    'base',
    'missing',
    'empty',
  ]);
  assert.equal(report.tokens, Math.ceil(body.length / 4));
  assert.deepEqual(report.missing, ['missing', 'empty']);
  assert.deepEqual(report.duplicates, [['base:2 Uno', 'base:4 Dos']]);
  assert.equal(report.sections[0].title, 'Dos');
});
