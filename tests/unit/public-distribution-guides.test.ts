import { test } from 'node:test';
import { checkDistributionGuides } from '../../src/tools/check-distribution-guides.js';
import { renderDistributionGuides } from '../../src/infrastructure/public-distribution-guides.js';
import assert from 'node:assert/strict';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { runNpxTsxSync } from '../../src/core/run-command.js';
import { syncPublicBuildArtifacts } from '../../src/infrastructure/sync-to-public.js';

const root = resolve(import.meta.dirname, '../..');

test('requires a product and catches missing and escaping links outside the canonical subset', () => {
  const base = mkdtempSync(join(tmpdir(), 'gv-link-'));
  const target = join(base, 'product');
  mkdirSync(join(target, 'docs/getting-started'), { recursive: true });
  assert.throws(() => checkDistributionGuides(target), /Missing product/);
  writeFileSync(join(base, 'outside.md'), '');
  writeFileSync(join(target, 'README.md'), '[outside](../outside.md) [web](https://example.org)');
  writeFileSync(
    join(target, 'docs/getting-started/README.md'),
    '[start](../../README.md#guide) ![image](gone.png)\n[ref]: missing.md\n```\n[sample](absent)\n```',
  );
  const result = checkDistributionGuides(target);
  assert.equal(result.files, 2);
  assert.equal(result.links, 4);
  assert.deepEqual(result.broken.map((b) => b.url).sort(), [
    '../outside.md',
    'gone.png',
    'missing.md',
  ]);
});

test('renders the staged guides without hiding unknown links, valid links or fenced examples', () => {
  const target = mkdtempSync(join(tmpdir(), 'gv-guides-'));
  const files = [
    'docs/architecture/README.md',
    'docs/brand/DESIGN-DECISIONS-LOG.md',
    'docs/brand/README.md',
    'docs/brand/UI-STANDARD-ECOSYSTEM.md',
    'docs/getting-started/DEVELOPER-SETUP.md',
    'docs/getting-started/README.md',
    'docs/guides/AI-CONFIGURATION.md',
    'docs/guides/ARTIFACT-RETENTION.md',
    'docs/guides/AUDIT-WORKFLOW.md',
    'docs/guides/instaladores-windows.md',
    'docs/guides/MULTI-TOOL-USAGE.md',
    'docs/guides/README.md',
    'docs/guides/SCRIPT-LIFECYCLE.md',
    'docs/guides/TECHNICAL-ONBOARDING.md',
    'docs/guides/TESTING-STRATEGY.md',
    'docs/marketing/README.md',
    'docs/presentations/README.md',
    'docs/presentations/STACK-FACTS-BRIEF.md',
    'docs/reference/PLUGIN-ARCHITECTURE.md',
    'docs/reference/SUBAGENT-ARCHITECTURE.md',
    'docs/technical/STACK-DOCUMENTATION.md',
    'docs/presentations/decks/README.md',
  ];
  for (const name of [...files, 'package.json']) {
    mkdirSync(dirname(join(target, name)), { recursive: true });
    copyFileSync(join(root, name), join(target, name));
  }
  const index = join(target, 'docs/architecture/README.md');
  const internal = '[status](../status/PRESENCIA-PUBLICA-Y-DISENO.md)';
  writeFileSync(
    index,
    [internal, '[brand](../brand/README.md)', '[unknown](new.md)', '```', internal, '```'].join(
      '\n',
    ),
  );
  renderDistributionGuides(target);
  const read = (file: string) => readFileSync(join(target, file), 'utf8');
  const body = read('docs/architecture/README.md');
  assert.equal(body.split(internal).length, 2);
  assert.ok(body.includes('[brand](../brand/README.md)'));
  assert.ok(body.includes('[unknown](new.md)'));
  assert.ok(body.includes('status (referencia interna)'));
  for (const name of files.filter((f) => f !== 'docs/getting-started/README.md')) {
    const link = read(name).match(/\[Guía vigente de instalación y uso\]\((.*?)\)/);
    assert.ok(link, name);
    assert.equal(
      resolve(target, dirname(name), link[1]),
      join(target, 'docs/getting-started/README.md'),
    );
  }
  const guide = read('docs/getting-started/README.md');
  const pkg = JSON.parse(read('package.json'));
  for (const fact of [
    pkg.version,
    pkg.packageManager,
    pkg.engines.node,
    'ODD',
    'TypeScript',
    '80 %',
    'publicación manual',
  ]) {
    assert.ok(guide.includes(fact), fact);
  }
  assert.doesNotMatch(read('docs/technical/STACK-DOCUMENTATION.md'), /ZCode|Kimi|Qoder/i);
});

test('refuses inherited public entries before writing any product files', () => {
  for (const directory of [true, false]) {
    const target = mkdtempSync(join(tmpdir(), 'gv-stale-'));
    const entry = join(target, 'public');
    if (directory) mkdirSync(entry);
    const original = directory ? join(entry, 'manifest.json') : entry;
    writeFileSync(original, 'keep');
    const result = runNpxTsxSync(
      'src/infrastructure/sync-to-public.ts',
      ['--skip-push', '--public-repo', target, '--private-repo', root],
      { cwd: root },
    );
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Inherited public/);
    assert.equal(readFileSync(original, 'utf8'), 'keep');
    assert.equal(existsSync(join(target, 'scripts')), false);
  }
});

test('only exports protected build inputs and preserves ignored skill stubs', () => {
  const build = mkdtempSync(join(tmpdir(), 'gv-build-'));
  const target = mkdtempSync(join(tmpdir(), 'gv-product-'));
  for (const group of ['protected', 'public']) {
    mkdirSync(join(build, group));
    writeFileSync(join(build, group, 'manifest.json'), group);
  }
  syncPublicBuildArtifacts(build, target);
  assert.equal(existsSync(join(target, 'public')), false);
  assert.equal(readFileSync(join(build, 'public', 'manifest.json'), 'utf8'), 'public');
  assert.equal(readFileSync(join(target, 'protected', 'manifest.json'), 'utf8'), 'protected');
});
