#!/usr/bin/env node

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  existsSync,
  rmSync,
  readdirSync,
  readFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readJsonOrThrow } from '../../src/core/json-io.js';
import { isExcludedPath, stagePayload, PAYLOAD_ENTRIES } from '../../src/installer/payload.ts';

import { renderPrivacyNotice } from '../../src/installer/privacy-notice.ts';

test('NSIS privacy page keeps links, accents and data warnings in plain Spanish', () => {
  const source = readFileSync('docs/guides/installer-privacy.md', 'utf8');
  const notice = renderPrivacyNotice(source);
  assert.equal(renderPrivacyNotice(source.replace(/\r?\n/g, '\r\n')), notice);
  assert.doesNotMatch(notice, /^#|`|\]\(|(?<!\r)\n/m);
  for (const [, value] of source.matchAll(/\((https:\/\/[^)]+)\)/g))
    assert.ok(notice.includes(value));
  assert.match(notice, /Conservación y eliminación/);
  assert.match(notice, /\.runtime\/gentle-vanguard\.db/);
  assert.match(notice, /node_modules se elimina completo/);
  assert.throws(() => renderPrivacyNotice('  '), /Missing/);
});

const editorialFiles = [
  'providers/whisper-api.ts',
  'providers/subtitles.ts',
  'types.ts',
  'types/whisper-node.d.ts',
].map((path) => 'packages/gv-shorts-core/src/' + path);

function makeFakeRepo(): string {
  const root = mkdtempSync(join(tmpdir(), 'gv-payload-test-'));
  for (const path of editorialFiles) {
    mkdirSync(join(root, path, '..'), { recursive: true });
    writeFileSync(join(root, path), 'export {};');
  }
  // Required executable entries
  mkdirSync(join(root, 'src', 'core'), { recursive: true });
  writeFileSync(join(root, 'src', 'core', 'demo.ts'), 'export const demo = 1;\n');
  mkdirSync(join(root, 'config'), { recursive: true });
  writeFileSync(join(root, 'config', 'installer-manifest.json'), '{}\n');
  writeFileSync(join(root, 'package.json'), '{"version":"0.0.0-test"}\n');
  writeFileSync(join(root, 'pnpm-lock.yaml'), 'lockfileVersion: 9.0\n');
  writeFileSync(join(root, 'pnpm-workspace.yaml'), 'packages:\n  - apps/*\n');
  writeFileSync(join(root, 'tsconfig.json'), '{}\n');
  writeFileSync(join(root, '.lefthook.yml'), 'pre-commit:\n');
  writeFileSync(join(root, 'opencode.json'), '{}\n');
  writeFileSync(join(root, 'README-PUBLIC.md'), '# GV\n');
  mkdirSync(join(root, 'docs/getting-started'), { recursive: true });
  writeFileSync(join(root, 'docs/getting-started/guide.md'), '# Guide\n');
  mkdirSync(join(root, 'packages/shared/src'), { recursive: true });
  writeFileSync(join(root, 'packages/shared/src/index.ts'), 'export const shared = true;');
  mkdirSync(join(root, 'adapters'), { recursive: true });
  writeFileSync(join(root, 'adapters/index.ts'), 'export {};');
  mkdirSync(join(root, 'tests', 'smoke'), { recursive: true });
  writeFileSync(join(root, 'tests', 'smoke', 'smoke.ps1'), 'ok\n');
  mkdirSync(join(root, 'scripts', 'database'), { recursive: true });
  writeFileSync(join(root, 'scripts', 'database', 'db-health.ts'), 'ok\n');
  mkdirSync(join(root, 'scripts', 'recovery'), { recursive: true });
  writeFileSync(join(root, 'scripts', 'recovery', 'recover.ts'), 'ok\n');
  mkdirSync(join(root, 'apps', 'web-dashboard'), { recursive: true });
  writeFileSync(join(root, 'apps', 'web-dashboard', 'index.html'), '<html></html>\n');
  // Forbidden payloads that must never leak into an installer
  mkdirSync(join(root, 'keys'), { recursive: true });
  writeFileSync(join(root, 'keys', 'master.key'), 'SECRET');
  writeFileSync(join(root, 'provenance-private.pem'), 'PRIVATE');
  writeFileSync(join(root, '.env'), 'API_KEY=x');
  mkdirSync(join(root, '.runtime'), { recursive: true });
  writeFileSync(join(root, '.runtime', 'gentle-vanguard.db'), 'DB');
  mkdirSync(join(root, 'src', 'security'), { recursive: true });
  writeFileSync(join(root, 'src', 'security', '.gateguard-state.json'), '{}');
  mkdirSync(join(root, 'node_modules', 'left-pad'), { recursive: true });
  writeFileSync(join(root, 'node_modules', 'left-pad', 'index.js'), 'x');
  return root;
}

test('isExcludedPath refuses keys, key material, env files and runtime state', () => {
  for (const p of [
    'keys/master.key',
    'alexandria-drafts.test.ts',
    'tests/unit/khorall-header.test.ts',
    'keys\\master.key',
    'secrets/api.key',
    'cert.pem',
    '.env',
    '.runtime/gentle-vanguard.db',
    'src/security/.gateguard-state.json',
    'src\\security\\.gateguard-state.json',
    '.session/state.json',
    '.telemetry/spans/x.json',
    'node_modules/left-pad/index.js',
    'dist/bundle.js',
    // Repo strategy 2026-09-20: apps never ship in the installer .exe
    'apps/web-dashboard/index.html',
    'apps\\gv-music\\src\\main.ts',
  ]) {
    assert.equal(isExcludedPath(p), true, `expected exclusion for ${p}`);
  }
});

test('isExcludedPath allows normal distribution paths', () => {
  for (const p of ['src/core/demo.ts', 'config/installer-manifest.json', 'docs/guide.md']) {
    assert.equal(isExcludedPath(p), false, `expected inclusion for ${p}`);
  }
});

test('installer ships only reviewed configuration and leaves local settings intact', () => {
  const repo = makeFakeRepo();
  const stage = join(repo, '_stage');
  try {
    const config = join(repo, 'config');
    mkdirSync(join(config, 'internal'));
    writeFileSync(join(config, 'internal/client.json'), 'private');
    writeFileSync(join(config, 'future.json'), 'private');
    writeFileSync(join(config, 'upstream-watch.json'), 'private');
    writeFileSync(join(config, 'upstream-watch.public.json'), '{}');
    writeFileSync(
      join(repo, 'opencode.json'),
      '{"mcp":{"servers":{"filesystem":{"command":["private"]}}}}',
    );
    stagePayload(repo, stage);
    assert.deepEqual(readdirSync(join(stage, 'config')).sort(), [
      'installer-manifest.json',
      'upstream-watch.json',
      'upstream-watch.public.json',
    ]);
    assert.equal(readFileSync(join(stage, 'config/upstream-watch.json'), 'utf8'), '{}');
    assert.doesNotMatch(readFileSync(join(stage, 'opencode.json'), 'utf8'), /private/);
    assert.match(readFileSync(join(repo, 'opencode.json'), 'utf8'), /private/);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test('stagePayload copies required entries and never copies secret paths', () => {
  const repo = makeFakeRepo();
  const stage = join(repo, '_stage');
  try {
    writeFileSync(
      join(repo, 'package.json'),
      JSON.stringify({
        scripts: { 'exe:build': 'private', 'exe:verify': 'private', 'gv:installer': 'public' },
      }),
    );
    const result = stagePayload(repo, stage);
    assert.deepEqual(readJsonOrThrow<{ scripts: unknown }>(join(stage, 'package.json')).scripts, {
      'gv:installer': 'public',
    });
    assert.ok(result.copiedEntries.includes('src'));
    assert.ok(existsSync(join(stage, 'src', 'core', 'demo.ts')));
    assert.ok(existsSync(join(stage, 'package.json')));
    // Apps are private local-first products: never staged into the .exe
    assert.equal(
      existsSync(join(stage, 'apps')),
      false,
      'apps/ must not be staged (repo strategy 2026-09-20)',
    );
    // Secret/state exclusions
    assert.equal(existsSync(join(stage, 'keys')), false, 'keys/ must not be staged');
    assert.equal(existsSync(join(stage, '.runtime')), false, '.runtime must not be staged');
    assert.equal(existsSync(join(stage, 'src/security/.gateguard-state.json')), false);
    assert.equal(existsSync(join(stage, 'node_modules')), false, 'node_modules must not be staged');
    assert.equal(existsSync(join(stage, '.env')), false, '.env must not be staged');
    assert.ok(!result.copiedEntries.some((entry) => isExcludedPath(entry)));
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test('stagePayload throws when a required entry is missing', () => {
  const repo = makeFakeRepo();
  const stage = join(repo, '_stage2');
  try {
    rmSync(join(repo, 'pnpm-lock.yaml'));
    assert.throws(
      () => stagePayload(repo, stage),
      /Required payload entry missing: pnpm-lock.yaml/,
    );
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test('installer requires the four editorial sources and excludes their neighbours', () => {
  const repo = makeFakeRepo();
  const stage = join(repo, '_editorial');
  try {
    const extra = 'packages/gv-shorts-core/src/providers/private.ts';
    writeFileSync(join(repo, extra), 'PRIVATE');
    stagePayload(repo, stage);
    for (const file of editorialFiles) assert.ok(existsSync(join(stage, file)), file);
    assert.equal(existsSync(join(stage, extra)), false);
    rmSync(join(repo, editorialFiles[0]!));
    assert.throws(() => stagePayload(repo, stage), /whisper-api\.ts/);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test('installer excludes client-only modules whose inputs stay private', () => {
  const repo = makeFakeRepo();
  const stage = join(repo, '_client-boundary');
  const privateSources = [
    'src/atlassian-kit/index.ts',
    'src/content-operations/import-campaign.ts',
    'src/rdd/rdd-core.ts',
    'src/tools/verify-native-design.ts',
    'src/alexandria/documentation-scope.ts',
    'src/atlassian/reports/ott-confluence/area-coverage.ts',
  ];
  try {
    for (const path of privateSources) {
      mkdirSync(join(repo, path, '..'), { recursive: true });
      writeFileSync(join(repo, path), 'PRIVATE CLIENT FIXTURE');
    }
    stagePayload(repo, stage);
    for (const path of privateSources) assert.equal(existsSync(join(stage, path)), false, path);
    assert.ok(existsSync(join(stage, 'src/core/demo.ts')));
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test('payload entry list has no excluded paths by construction', () => {
  for (const entry of PAYLOAD_ENTRIES) {
    assert.equal(
      isExcludedPath(entry.path),
      false,
      `entry ${entry.path} must not be an excluded path`,
    );
  }
});

test('staged distribution includes shared runtime and adapters but excludes private documentation', () => {
  const repo = makeFakeRepo();
  const stage = join(repo, '_public-stage');
  try {
    const visuals = [
      'docs/assets/covers/gentle-vanguard-public-cover.png',
      'docs/assets/diagrams/gv-public-architecture.png',
      'docs/assets/diagrams/gv-publication-pipeline.png',
    ];
    for (const path of visuals) {
      mkdirSync(join(repo, path, '..'), { recursive: true });
      writeFileSync(join(repo, path), 'PUBLIC FIXTURE');
    }
    for (const path of [
      'docs/assets/covers/gentle-vanguard-cover.png',
      'docs/assets/diagrams/gv-stack-architecture.png',
      'docs/assets/repo-visuals.json',
      'tests/unit/repo-visuals-private.test.ts',
      'docs/clientes/proposal.md',
      'docs/sessions/local.md',
      'docs/status/private.md',
      'docs/marketing/archive/internal.md',
      'docs/presentations/decks/build/internal.ps1',
      'docs/presentations/public-presence.html',
    ]) {
      mkdirSync(join(repo, path, '..'), { recursive: true });
      writeFileSync(join(repo, path), 'PRIVATE FIXTURE');
    }
    stagePayload(repo, stage);
    for (const path of visuals) assert.ok(existsSync(join(stage, path)), path);
    assert.ok(existsSync(join(stage, 'packages/shared/src/index.ts')));
    assert.ok(existsSync(join(stage, 'adapters/index.ts')));
    assert.ok(existsSync(join(stage, 'docs/getting-started/guide.md')));
    for (const path of [
      'docs/assets/covers/gentle-vanguard-cover.png',
      'docs/assets/diagrams/gv-stack-architecture.png',
      'docs/assets/repo-visuals.json',
      'tests/unit/repo-visuals-private.test.ts',
      'docs/clientes',
      'docs/sessions',
      'docs/status',
      'docs/marketing/archive',
      'docs/presentations/decks/build/internal.ps1',
      'docs/presentations/public-presence.html',
    ]) {
      assert.equal(existsSync(join(stage, path)), false, path);
    }
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test('public build requires an exported tree and preserves its manifest', (t) => {
  const root = makeFakeRepo();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const target = join(root, 'build');
  const stage = () => stagePayload(root, target, 'public');
  assert.throws(stage, /clean public checkout/);
  const excluded = [
    'scripts/database',
    'scripts/recovery',
    '.lefthook.yml',
    'opencode.json',
    'README-PUBLIC.md',
  ];
  for (const path of excluded) rmSync(join(root, path), { recursive: true });
  const manifest = join('config', 'installer-manifest.json');
  writeFileSync(
    join(root, manifest),
    JSON.stringify({ runtime: { configuration: ['opencode.json'] } }),
  );
  assert.throws(stage, /public installer manifest/);
  writeFileSync(join(root, manifest), JSON.stringify({ runtime: { configuration: [] } }));
  for (const name of ['VERSION', 'LICENSE', 'README.md']) writeFileSync(join(root, name), name);
  stage();
  assert.deepEqual(readFileSync(join(root, manifest)), readFileSync(join(target, manifest)));
  assert.equal(readFileSync(join(target, 'README.md'), 'utf8'), 'README.md');
  for (const path of [...excluded, '.env', 'keys', 'apps'])
    assert.ok(!existsSync(join(target, path)));
  assert.throws(() => stagePayload(root, target), /Required payload entry missing/);
});
