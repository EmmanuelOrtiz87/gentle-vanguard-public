#!/usr/bin/env node

/**
 * installer/payload.ts — Stages the installer payload from the repository.
 *
 * The payload is the executable public distribution: source, configuration,
 * docs and lockfile. It never contains secrets, encryption keys, runtime
 * state or node_modules (policy: config/installer-manifest.json
 * `installerPolicy.neverBundlesSecrets`).
 */

import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';

export interface PayloadResult {
  stagedDir: string;
  copiedEntries: string[];
  skippedSecretPaths: string[];
}

/** Paths that must never enter an installer payload (defense in depth). */
const SECRET_PATH_PATTERNS: RegExp[] = [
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

/** Shared by NSIS staging and the public source exporter. */
export const PUBLIC_EXCLUDED_SOURCE_PATHS = [
  ...PRIVATE_CLIENT_SOURCE_PATHS,
  'src/atlassian-kit',
  // Academy portal/CRM and the document inventory policy are private dependencies.
  'src/commerce',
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
export function isPublicDocumentation(relativePath: string): boolean {
  const path = relativePath.replaceAll('\\', '/');
  if (path === 'docs') return true;
  if (path === 'docs/presentations/public-presence.html') return false;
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
export function stagePayload(repoRoot: string, stagedDir: string): PayloadResult {
  const root = resolve(repoRoot);
  const target = resolve(stagedDir);
  rmSync(target, { recursive: true, force: true });
  mkdirSync(target, { recursive: true });

  const copiedEntries: string[] = [];
  const skippedSecretPaths: string[] = [];

  for (const entry of PAYLOAD_ENTRIES) {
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
        const rel = src.slice(root.length + 1);
        return !isExcludedPath(rel) && (!/^docs([/\\]|$)/.test(rel) || isPublicDocumentation(rel));
      },
    });
    copiedEntries.push(entry.path);
  }

  return { stagedDir: target, copiedEntries, skippedSecretPaths };
}
