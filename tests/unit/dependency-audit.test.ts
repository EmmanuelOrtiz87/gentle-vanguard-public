import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync, mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { load } from 'js-yaml';
import { LOCAL_QUARANTINE } from '../../src/core/local-quarantine.js';
import * as hook from '../../src/infrastructure/npm-audit-pre-push.js';
import * as checker from '../../src/security/dependency-security-checker.js';
import { addedContent, scanAddedContent } from '../../src/security/secret-scan-gate.js';

const clean = { critical: 0, high: 0, moderate: 0, low: 0, info: 0 };
const report = (counts: object) => JSON.stringify({ metadata: { vulnerabilities: counts } });
const result = (stdout: string, status: number | null = 0) => ({
  stdout,
  status,
  error: null,
  signal: null,
  stderr: 'private sentinel',
});

test('both secret hooks block and native scan sees the second staged file', () => {
  const hooks = load(readFileSync('.lefthook.yml', 'utf8')) as Record<
    string,
    { commands: Record<string, { run: string }> }
  >;
  const commands = hooks['pre-commit'].commands;
  assert.equal(
    commands.secretlint.run,
    'node node_modules/secretlint/bin/secretlint.js --secretlintrc .secretlintrc.json {staged_files}',
  );
  assert.equal(
    commands['secret-scanner'].run,
    'node --import tsx src/security/secret-scan-gate.ts --staged',
  );
  const fake = 'AKIA' + 'Q'.repeat(16);
  const diff = ['+++ b/first.ts', '+safe', '+++ b/second.ts', '+' + fake].join('\n');
  const { findings } = scanAddedContent(addedContent(diff));
  assert.match(findings.join(' '), /second\.ts/);
  assert.ok(!findings.join(' ').includes(fake));
});

test('invalid evidence and execution errors never pass either audit', (t) => {
  assert.equal(typeof checker.auditExitCode, 'function');
  const root = mkdtempSync(join(tmpdir(), 'gv-audit-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  assert.equal(
    hook.npmAuditPrePush([], root, () => result(report(clean))),
    2,
  );
  writeFileSync(join(root, 'package.json'), '{}');
  writeFileSync(join(root, 'pnpm-lock.yaml'), '');
  for (const bad of [
    result(''),
    result('{}'),
    result('network error', 1),
    result(report({})),
    result(report({ ...clean, high: '0' })),
    result(report({ ...clean, low: -1 })),
    result(report({ ...clean, total: 2 })),
    result(report(clean), 1),
    result(report(clean), 2),
    result(report(clean), null),
    { ...result(report(clean)), error: new Error('private sentinel') },
    result(JSON.stringify({ error: {}, metadata: { vulnerabilities: clean } })),
  ]) {
    assert.equal(
      hook.npmAuditPrePush([], root, () => bad),
      2,
    );
    const checked = checker.checkDependencySecurity(root, () => bad);
    assert.equal(checked.compliant, false);
    assert.equal(checker.auditExitCode(checked), 2);
    assert.ok(!JSON.stringify(checked).includes('private sentinel'));
  }
});

test('audit discovery excludes quarantined apps even with a lockfile', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'gv-audit-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const normal = join(root, 'apps', 'fixture');
  for (const path of [join(root, LOCAL_QUARANTINE), normal]) {
    mkdirSync(path, { recursive: true });
    writeFileSync(join(path, 'package.json'), '{}');
    writeFileSync(join(path, 'pnpm-lock.yaml'), '');
  }
  assert.deepEqual(hook.discoverAuditRoots(root), [root, normal]);
});

test('accented paths are scanned and unknown Git headers never yield clean evidence', () => {
  const fake = 'AKIA' + 'Q'.repeat(16);
  const patch = (header: string) =>
    ['diff --git a/x b/x', '--- /dev/null', header, '@@ -0,0 +1 @@', '+' + fake].join('\n');
  const parsed = addedContent(patch('+++ b/área de pruebas/acción.ts\t'));
  assert.equal(parsed.get('área de pruebas/acción.ts'), fake);
  assert.ok(scanAddedContent(parsed).findings.length);
  assert.throws(() => addedContent(patch('+++ "b/acci\\303\\263n.ts"')));
  assert.throws(() => addedContent(patch('+++ wrong-prefix.ts')));
  assert.throws(() => addedContent(patch('')));
  assert.equal(addedContent('+++ /dev/null\n@@ -1 +0,0 @@\n-old').size, 0);
  assert.equal(addedContent('+++ b/file.ts\n@@ -0,0 +1 @@\n+++value').get('file.ts'), '++value');
});

test('both managers include dev, apply separate thresholds and count total once', (t) => {
  assert.equal(typeof checker.auditExitCode, 'function');
  const root = mkdtempSync(join(tmpdir(), 'gv-audit-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const app = join(root, 'apps', 'fixture');
  mkdirSync(app, { recursive: true });
  for (const path of [root, app]) writeFileSync(join(path, 'package.json'), '{}');
  writeFileSync(join(root, 'pnpm-lock.yaml'), '');
  writeFileSync(join(app, 'package-lock.json'), '{}');
  const calls: string[][] = [];
  const run = (pm: string, args: string[] = []) => {
    calls.push([pm, ...args]);
    return pm === 'npm'
      ? result(report({ ...clean, moderate: 1, total: 1 }), 1)
      : result(report(clean));
  };
  assert.equal(hook.npmAuditPrePush([], root, run), 1);
  assert.deepEqual(calls, [
    ['pnpm', 'audit', '--json'],
    ['npm', 'audit', '--include=dev', '--json'],
  ]);
  for (const flag of ['--AuditLevel', '--audit-level'])
    assert.equal(hook.npmAuditPrePush([flag, 'high'], root, run), 0);
  assert.equal(hook.npmAuditPrePush(['--audit-level', 'invalid'], root, run), 2);
  const moderate = checker.checkDependencySecurity(app, run);
  assert.equal(checker.auditExitCode(moderate), 0);
  assert.equal(moderate.audit?.total, 1);
  assert.equal(
    checker.auditExitCode(
      checker.checkDependencySecurity(root, () => result(report({ ...clean, high: 1 }), 1)),
    ),
    1,
  );
  assert.equal(
    hook.npmAuditPrePush([], root, (pm) => (pm === 'npm' ? result('') : result(report(clean)))),
    2,
  );
});
