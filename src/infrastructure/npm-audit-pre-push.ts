#!/usr/bin/env node

import { existsSync, readdirSync } from 'fs';
import { join } from 'path';
import { pathToFileURL } from 'url';
import { isQuarantinedApp } from '../core/local-quarantine.js';
import { runSync } from '../core/run-command.js';
import { auditDependencies } from '../security/dependency-security-checker.js';

const VALID_LEVELS = ['critical', 'high', 'moderate', 'low'] as const;
type AuditLevel = (typeof VALID_LEVELS)[number];

const BLOCK_LEVELS: Record<AuditLevel, AuditLevel[]> = {
  critical: ['critical'],
  high: ['critical', 'high'],
  moderate: ['critical', 'high', 'moderate'],
  low: ['critical', 'high', 'moderate', 'low'],
};

function parseArgs(args: string[]): { auditLevel: AuditLevel; verbose: boolean } | null {
  let auditLevel: AuditLevel = 'moderate';
  let verbose = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--audit-level' || args[i] === '--AuditLevel') {
      const level = args[i + 1]?.toLowerCase() as AuditLevel;
      if (!VALID_LEVELS.includes(level)) return null;
      auditLevel = level;
      i++;
    } else if (args[i] === '--verbose' || args[i] === '-v') {
      verbose = true;
    } else return null;
  }
  return { auditLevel, verbose };
}

export function discoverAuditRoots(root: string): string[] {
  const appsRoot = join(root, 'apps');
  if (!existsSync(appsRoot)) return [root];

  const appRoots = readdirSync(appsRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !isQuarantinedApp('apps/' + entry.name))
    .map((entry) => join(appsRoot, entry.name))
    .filter(
      (appRoot) =>
        existsSync(join(appRoot, 'package.json')) &&
        (existsSync(join(appRoot, 'pnpm-lock.yaml')) ||
          existsSync(join(appRoot, 'package-lock.json')) ||
          existsSync(join(appRoot, 'npm-shrinkwrap.json'))),
    )
    .sort();

  return [root, ...appRoots];
}

export function npmAuditPrePush(
  args = process.argv.slice(2),
  cwd = process.cwd(),
  run = runSync,
): number {
  const parsed = parseArgs(args);
  if (!parsed || !existsSync(join(cwd, 'package.json'))) {
    console.error('[npm-audit] Invalid arguments or missing root package.json');
    return 2;
  }
  const { auditLevel, verbose } = parsed;
  let blocked = false;
  try {
    for (const root of discoverAuditRoots(cwd)) {
      const relative = root === cwd ? '.' : root.slice(cwd.length + 1);
      const audit = auditDependencies(root, run);
      if (!audit) {
        console.error(`[npm-audit] No valid audit evidence for ${relative}`);
        return 2;
      }
      if (verbose) console.log('[npm-audit]', relative, audit);
      if (BLOCK_LEVELS[auditLevel].some((level) => audit[level] > 0)) {
        console.error(`[BLOCKED] ${audit.source} audit: ${auditLevel}+ findings in ${relative}`);
        blocked = true;
      }
    }
  } catch {
    console.error('[npm-audit] Unable to enumerate audit roots');
    return 2;
  }
  if (blocked) return 1;
  console.log(`[OK] Dependency audit passed (production + development, ${auditLevel}+)`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = npmAuditPrePush();
}
