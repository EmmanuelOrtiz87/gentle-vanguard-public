import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { runNpxTsxSync } from '../../src/core/run-command.js';
import { readJsonOrThrow } from '../../src/core/json-io.js';
import { runDocsQualityGate } from '../../src/tools/docs-quality-gate.js';
import { checkDocsFacts, type DocsFacts } from '../../src/tools/docs-facts-drift-gate.js';
import type { ValidationReport } from '../../src/session/session-close-validator.js';

test('a documented exception covers one exact claim and becomes stale when corrected', () => {
  const facts: DocsFacts = {
    version: '1.0.0',
    skills: { canonical: 17, indexed: 19, critical: 3 },
    agents: 2,
    checks: 9,
    ruleFiles: 1,
    npmScripts: 5,
    tsFiles: 8,
    testFiles: 3,
    nexus: { tables: 3, migrations: 1 },
    apps: { total: 2, native: 1, client: 1 },
    mcpServers: 1,
    watchtowerComponents: 2,
    academy: { courses: 2, ebooks: 1, toolkits: 3, products: 6 },
  };
  const first = { path: 'README.md', text: '# Catálogo\n18 skills canónicas' };
  const drift = checkDocsFacts([first], facts);
  assert.equal(drift.ok, false);
  assert.equal(drift.errors, 1);
  const [finding] = drift.findings;
  assert.equal(finding.fact, 'skills-canonical');
  assert.equal(finding.line, 2);
  const baseline = {
    entries: [
      { file: first.path, fact: finding.fact, claim: finding.claim, reason: 'temporary snapshot' },
    ],
  };
  const other = checkDocsFacts([first, { ...first, path: 'docs/guide.md' }], facts, baseline);
  assert.equal(other.baselined, 1);
  assert.equal(other.errors, 1);
  assert.equal(other.findings[0].file, 'docs/guide.md');
  const fixed = checkDocsFacts(
    [{ ...first, text: first.text.replace('18', '17') }],
    facts,
    baseline,
  );
  assert.equal(fixed.ok, true);
  assert.equal(fixed.evaluated, 1);
  assert.equal(fixed.baselined, 0);
  assert.equal(fixed.findings[0].rule, 'facts/stale-baseline');
});

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'gv-session-docs-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  function put(path: string, text: string) {
    const dest = join(root, path);
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, text);
    return dest;
  }
  function run(script: string, args: string[]) {
    return runNpxTsxSync(resolve('src', script), args, {
      cwd: root,
      stdio: 'pipe',
      timeout: 30000,
      env: {
        ...process.env,
        GIT_CEILING_DIRECTORIES: dirname(root),
        GENTLE_VANGUARD_AUTOSTART_FORCE: '0',
        GENTLE_VANGUARD_RECOVER_IF_UNHEALTHY: '0',
        AUTOSTART_LOG_FILE: join(root, 'start.log'),
      },
    });
  }
  return { root, put, run };
}

test('a recent bootstrap clears the stale closing flag and preserves the existing lock', (t) => {
  const { root, put, run } = fixture(t);
  const marker = put('.session/.closing', 'previous');
  const lock = put('.runtime/session-autostart.lock', String(process.pid));
  const result = run('core/session-autostart.ts', []);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(existsSync(marker), false);
  assert.equal(readFileSync(lock, 'utf8'), String(process.pid));
  assert.match(readFileSync(join(root, 'start.log'), 'utf8'), /Skipping duplicate/);
  assert.equal(existsSync(join(root, '.session/checkpoints')), false);
});

test('close validator distinguishes quick from full, preserves pending work and rejects unknown modes', (t) => {
  const { root, put, run } = fixture(t);
  const state = { goal: 'validar', accomplished: ['A', 'B'], nextSteps: ['C'] };
  const current = put('.session/session-current.json', JSON.stringify(state));
  put('src/example.ts', 'export const ok = true;\n');
  const report = join(root, '.session/validation/close-validation-report.json');
  const check = (mode: string) =>
    run('session/session-close-validator.ts', ['--mode', mode, '--report', '--dry-run']);
  const invalid = check('unknown');
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /Invalid mode/);
  assert.equal(existsSync(report), false);
  for (const mode of ['quick', 'full']) {
    const result = check(mode);
    assert.equal(result.status, 0, result.stderr + result.stdout);
    const receipt = readJsonOrThrow<ValidationReport>(report);
    assert.equal(receipt.mode, mode);
    assert.equal(receipt.dryRun, true);
    assert.equal(receipt.summary.autoFixed, 0);
    assert.deepEqual(
      receipt.details.completeness,
      mode === 'quick'
        ? { goal: null, accomplished: 0, pending: 0 }
        : { goal: state.goal, accomplished: 2, pending: 1 },
    );
    assert.equal(
      receipt.issues.some((i) => i.message.includes('Pending next step: C')),
      mode === 'full',
    );
    assert.equal(readFileSync(current, 'utf8'), JSON.stringify(state));
  }
});

test('distribution docs catch internal references, stale installers, fences and images until repaired', (t) => {
  const { root, put } = fixture(t);
  put('config/apps.registry.json', JSON.stringify({ apps: [{ dir: 'apps/gv-music' }] }));
  put('config/apps.registry-exclusions.json', JSON.stringify({ excluded: [{ dir: 'apps/demo' }] }));
  put('apps/gv-music/package.json', JSON.stringify({ version: '3.2.1' }));
  const guide = 'apps/gv-music/standalone/README.md';
  put(guide, 'Command Center\nGV-Music-3.2.0-Windows-x64.exe');
  put('README-PUBLIC.md', 'cd apps/demo');
  put('packages/demo/README.md', '');
  put('README.md', '![missing](image.svg)\n```ts\n');
  const broken = runDocsQualityGate(root);
  assert.equal(broken.ok, false);
  assert.deepEqual([...new Set(broken.findings.map((f) => f.check))].sort(), [
    'app-readme',
    'app-usage-guide',
    'broken-image',
    'package-readme',
    'standalone-leak',
    'standalone-version',
    'unclosed-code-fence',
  ]);
  assert.equal(broken.findings.filter((f) => f.check === 'standalone-leak').length, 2);
  assert.ok(broken.findings.some((f) => f.file === 'apps/demo/README.md'));
  for (const app of ['gv-music', 'demo']) {
    put('apps/' + app + '/README.md', '# App');
    put('apps/' + app + '/docs/uso.md', '# Uso');
  }
  put('packages/demo/README.md', '# Demo');
  put('README-PUBLIC.md', '# Instalación');
  put(guide, 'GV-Music-3.2.1-Windows-x64.exe');
  put('image.svg', '<svg/>');
  put('README.md', '![local](image.svg)\n```ts\n![code](not-an-image.svg)\n```\n');
  const fixed = runDocsQualityGate(root);
  assert.deepEqual(fixed.findings, []);
  assert.equal(fixed.ok, true);
});
