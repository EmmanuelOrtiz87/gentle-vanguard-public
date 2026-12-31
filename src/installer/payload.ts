#!/usr/bin/env node

/**
 * installer/payload.ts — Stages the installer payload from the repository.
 *
 * The payload is the executable public distribution: source, configuration,
 * docs and lockfile. It never contains secrets, encryption keys, runtime
 * state or node_modules (policy: config/installer-manifest.json
 * `installerPolicy.neverBundlesSecrets`).
 */

import {
  cpSync,
  existsSync,
  mkdirSync,
  rmSync,
  readFileSync,
  writeFileSync,
  copyFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { readJsonOrThrow } from '../core/json-io.js';

export interface PayloadResult {
  stagedDir: string;
  copiedEntries: string[];
  skippedSecretPaths: string[];
}

/** Paths that must never enter an installer payload (defense in depth). */
const SECRET_PATH_PATTERNS: RegExp[] = [
  // Client fixtures refer to internal Confluence pages and private scripts.
  /(^|[/\\])(alexandria|khorall)-[^/\\]+\.test\.ts$/i,
  /(^|[/\\])keys([/\\]|$)/i,
  /\.key$/i,
  /\.pem$/i,
  /master\.key/i,
  /(^|[/\\])\.env$/i,
  /(^|[/\\])\.env\.(?!example$)[^/\\]+$/i,
  /(^|[/\\])\.git([/\\]|$)/i,
  /(^|[/\\])\.runtime([/\\]|$)/i,
  /(^|[/\\])\.session([/\\]|$)/i,
  /(^|[/\\])\.telemetry([/\\]|$)/i,
  /(^|[/\\])\.gateguard-state\.json$/i,
  /(^|[/\\])node_modules([/\\]|$)/i,
  /(^|[/\\])dist([/\\]|$)/i,
  // Repo strategy 2026-09-20: apps/ are private local-first products — they
  // never cross into the public distribution, including the installer .exe
  // (same boundary as sync-to-public.ts, which strips apps/ except the
  // academy-landing marketing site, and that one does NOT ship in the .exe).
  /^apps([/\\]|$)/i,
];

export const PRIVATE_CLIENT_SOURCE_PATHS = [
  'src/alexandria/documentation-scope.ts',
  'src/atlassian/reports/ott-confluence',
] as const;

// upstream-watch.json is generated only from the reviewed public copy.
const PUBLIC_CONFIG_INPUTS = new Set([
  'config/README.md',
  'config/PSScriptAnalyzerSettings.psd1',
  'config/ai-review.example.json',
  'config/github-runner.example.json',
  'config/installer-manifest.json',
  'config/model-router.json',
  'config/session-autostart.config.json',
  'config/upstream-watch.public.json',
  'config/workspace.example.json',
  'config/workspace.portable.example.json',
]);

/** Shared by NSIS staging and the public source exporter. */
export const PUBLIC_EXCLUDED_SOURCE_PATHS = [
  ...PRIVATE_CLIENT_SOURCE_PATHS,
  'src/atlassian-kit',
  // Academy portal/CRM and the document inventory policy are private dependencies.
  'src/commerce',
  // Sibling checkout hooks and app mirrors are bound to private destinations.
  'src/ops/app-reference-install.ts',
  'src/ops/private-apps-import.ts',
  'src/ops/private-apps-sync.ts',
  'src/ops/private-apps.ts',
  'src/ops/voice-private-map.ts',
  'tests/unit/private-apps-import.test.ts',
  'tests/unit/private-apps-sync.test.ts',
  'tests/unit/windows-exe.test.ts',
  // These suites import Command Center, Alexandria or private host configuration.
  'tests/unit/command-center-stop.test.ts',
  'tests/unit/rovo-brief.test.ts',
  'tests/unit/rovo-pilot-local-evidence.test.ts',
  'tests/unit/retired-integrations.test.ts',
  'tests/unit/repo-visuals-private.test.ts',
  'src/ops/product-controls.ts',
  'src/ops/verify-products.ts',
  'tests/unit/product-controls.test.ts',
  'tests/unit/operacion-apps.test.ts',
  'tests/unit/secret-scanner-private.test.ts',
  'src/tools/document-analysis.ts',
  'src/tools/document-audit.ts',
  'src/tools/document-clients.ts',
  'src/tools/document-operations.ts',
  'src/tools/document-triage.ts',
  'tests/unit/document-audit.test.ts',
  'tests/unit/document-clients.test.ts',
  'tests/unit/document-operations.test.ts',
  'tests/unit/document-quarantine.test.ts',
  'tests/unit/document-triage.test.ts',
  'src/content-operations/import-campaign.ts',
  'src/rdd/rdd-core.ts',
  'src/tools/verify-native-design.ts',
] as const;

// Apply only to disposable exports. The portal checks remain mandatory in the private tree.
export function finalizePublicRuntime(root: string, target: string): void {
  const pkg = join(target, 'package.json');
  if (existsSync(pkg)) {
    const data = JSON.parse(readFileSync(pkg, 'utf8'));
    if (data.scripts) {
      for (const command of [
        'apps:docs:install',
        'apps:import',
        'apps:sync',
        'apps:private',
        'exe:build',
        'exe:verify',
        'qa:monitor',
        'qa:products',
        'atlassian:report',
        'mp:simulate',
        'mp:reconcile',
        'mp:refund:record',
        'qa:quality',
      ])
        delete data.scripts[command];
      for (const command of Object.keys(data.scripts)) {
        if (/^(alexandria|khorall):/.test(command)) delete data.scripts[command];
      }
      writeFileSync(pkg, JSON.stringify(data, null, 2) + '\n');
    }
  }
  // Only this curated list may leave the stack. Never fall back to the private source list.
  const approved = join(root, 'config/upstream-watch.public.json');
  if (existsSync(approved)) {
    mkdirSync(join(target, 'config'), { recursive: true });
    // A fresh public checkout must also be able to build the installer.
    copyFileSync(approved, join(target, 'config/upstream-watch.public.json'));
    copyFileSync(approved, join(target, 'config/upstream-watch.json'));
  } else if (existsSync(join(root, 'config/upstream-watch.json'))) {
    throw Error('Missing reviewed monitor configuration');
  }
}

export const PUBLIC_EDITORIAL_SOURCES = [
  'packages/gv-shorts-core/src/providers/whisper-api.ts',
  'packages/gv-shorts-core/src/providers/subtitles.ts',
  'packages/gv-shorts-core/src/types.ts',
  'packages/gv-shorts-core/src/types/whisper-node.d.ts',
] as const;

export const PAYLOAD_ENTRIES: Array<{ path: string; required: boolean }> = [
  ...PUBLIC_EDITORIAL_SOURCES.map((path) => ({ path, required: true })),
  { path: 'src', required: true },
  { path: 'packages/shared', required: true },
  { path: 'adapters', required: true },
  { path: 'config', required: true },
  { path: 'docs', required: true },
  { path: 'tests/smoke', required: true },
  { path: 'scripts/database', required: true },
  { path: 'scripts/recovery', required: true },
  { path: 'package.json', required: true },
  { path: 'pnpm-lock.yaml', required: true },
  { path: 'pnpm-workspace.yaml', required: true },
  { path: 'tsconfig.json', required: true },
  { path: '.lefthook.yml', required: true },
  { path: 'opencode.json', required: true },
  { path: 'README-PUBLIC.md', required: true },
  { path: 'VERSION', required: false },
  { path: 'LICENSE', required: false },
];

/** Curated documentation shared by the installer and public repository. */
export const PUBLIC_DOC_DIRECTORIES = [
  'getting-started',
  'guides',
  'marketing',
  'supplementary',
  'presentations',
  'brand',
];
export const PUBLIC_VISUAL_ASSETS = [
  'docs/assets/covers/gentle-vanguard-public-cover.png',
  'docs/assets/diagrams/gv-public-architecture.png',
  'docs/assets/diagrams/gv-publication-pipeline.png',
] as const;

/** Generated monitor config is an output only, never a private input. */
export function isPublicConfigOutput(path: string): boolean {
  return path === 'config/upstream-watch.json' || PUBLIC_CONFIG_INPUTS.has(path);
}

export function isPublicDocumentation(relativePath: string): boolean {
  const path = relativePath.replaceAll('\\', '/');
  if (/\.ps1$/i.test(path)) return false;
  if (/^docs\/marketing\/archive(?:\/|$)/i.test(path)) return false;
  if (path === 'docs') return true;
  if (path === 'docs/presentations/public-presence.html') return false;
  if (
    path === 'docs/assets' ||
    path === 'docs/assets/covers' ||
    path === 'docs/assets/diagrams' ||
    (PUBLIC_VISUAL_ASSETS as readonly string[]).includes(path)
  ) {
    return true;
  }
  return (
    PUBLIC_DOC_DIRECTORIES.some(
      (dir) => path === `docs/${dir}` || path.startsWith(`docs/${dir}/`),
    ) ||
    [
      'docs/technical/STACK-DOCUMENTATION.md',
      'docs/REPOSITORY-PUBLICATION.md',
      'docs/EXAMPLES.md',
    ].includes(path)
  );
}

/** True when a relative path matches any secret/state exclusion pattern. */
export function isExcludedPath(relativePath: string): boolean {
  const normalized = relativePath.replaceAll('\\', '/');
  return (
    SECRET_PATH_PATTERNS.some((pattern) => pattern.test(relativePath)) ||
    PUBLIC_EXCLUDED_SOURCE_PATHS.some(
      (path) => normalized === path || normalized.startsWith(`${path}/`),
    )
  );
}

/**
 * Copy the payload entries from `repoRoot` into `stagedDir`.
 * Secret paths are refused even if they appear in the entry list.
 */
export function stagePayload(
  repoRoot: string,
  stagedDir: string,
  sourceKind: 'private' | 'public' = 'private',
): PayloadResult {
  const root = resolve(repoRoot);
  const target = resolve(stagedDir);
  const publicBuild = sourceKind === 'public';
  const privateEntries = new Set([
    'scripts/database',
    'scripts/recovery',
    '.lefthook.yml',
    'opencode.json',
    'README-PUBLIC.md',
  ]);
  if (publicBuild) {
    for (const path of privateEntries) {
      if (existsSync(join(root, path))) throw Error('Expected a clean public checkout: ' + path);
    }
    const manifest = readJsonOrThrow<{ runtime?: { configuration?: string[] } }>(
      join(root, 'config/installer-manifest.json'),
    );
    const config = manifest.runtime?.configuration;
    if (!Array.isArray(config) || config.includes('opencode.json')) {
      throw Error('Expected the exported public installer manifest');
    }
  }
  rmSync(target, { recursive: true, force: true });
  mkdirSync(target, { recursive: true });

  const copiedEntries: string[] = [];
  const skippedSecretPaths: string[] = [];

  const entries = publicBuild
    ? [
        ...PAYLOAD_ENTRIES.filter((entry) => entry.required && !privateEntries.has(entry.path)),
        { path: 'README.md', required: true },
        { path: 'LICENSE', required: true },
        { path: 'VERSION', required: true },
      ]
    : PAYLOAD_ENTRIES;
  for (const entry of entries) {
    if (isExcludedPath(entry.path)) {
      skippedSecretPaths.push(entry.path);
      continue;
    }
    const source = join(root, entry.path);
    if (!existsSync(source)) {
      if (entry.required) throw new Error(`Required payload entry missing: ${entry.path}`);
      continue;
    }
    cpSync(source, join(target, entry.path), {
      recursive: true,
      filter: (src) => {
        const rel = src.slice(root.length + 1).replaceAll('\\', '/');
        if (rel.startsWith('config/')) return PUBLIC_CONFIG_INPUTS.has(rel);
        return !isExcludedPath(rel) && (!/^docs([/\\]|$)/.test(rel) || isPublicDocumentation(rel));
      },
    });
    copiedEntries.push(entry.path);
  }

  finalizePublicRuntime(root, target);
  if (publicBuild) return { stagedDir: target, copiedEntries, skippedSecretPaths };
  // A local filesystem server must never inherit the publisher's home directory.
  const configPath = join(target, 'opencode.json');
  const config = readJsonOrThrow<{ mcp?: { servers?: { filesystem?: unknown } } }>(configPath);
  if (config.mcp?.servers?.filesystem) {
    delete config.mcp.servers.filesystem;
    writeFileSync(configPath, JSON.stringify(config, null, 2) + '\n');
  }
  return { stagedDir: target, copiedEntries, skippedSecretPaths };
}
