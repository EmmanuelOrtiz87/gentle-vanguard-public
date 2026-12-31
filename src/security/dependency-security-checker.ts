#!/usr/bin/env node
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runSync } from '../core/run-command.js';

export interface DependencySecurityResult {
  compliant: boolean;
  issues?: string[];
  recommendations?: string[];
  /** Real audit data: { source, high, critical, moderate, low, total } */
  audit?: {
    source: 'pnpm' | 'npm' | 'none';
    high: number;
    critical: number;
    moderate: number;
    low: number;
    total: number;
  };
}

type Audit = NonNullable<DependencySecurityResult['audit']>;

/** Use the manager owning this lockfile. Never substitute a different tree on error. */
export function auditDependencies(root: string, run = runSync): Audit | null {
  const source = existsSync(join(root, 'pnpm-lock.yaml')) ? 'pnpm' : 'npm';
  if (
    source === 'npm' &&
    !existsSync(join(root, 'package-lock.json')) &&
    !existsSync(join(root, 'npm-shrinkwrap.json'))
  )
    return null;
  // pnpm --dev means development ONLY. npm --include=dev overrides omit=dev.
  const args = source === 'pnpm' ? ['audit', '--json'] : ['audit', '--include=dev', '--json'];
  try {
    const result = run(source, args, { cwd: root, timeout: 60_000, maxBuffer: 16 * 1024 * 1024 });
    if (result.error || result.signal || (result.status !== 0 && result.status !== 1)) return null;
    const data = JSON.parse(result.stdout);
    const counts = data?.metadata?.vulnerabilities;
    if (data?.error || data?.errors || !counts) return null;
    const { critical, high, moderate, low, info = 0 } = counts;
    const levels = [critical, high, moderate, low, info];
    if (!levels.every((n) => Number.isSafeInteger(n) && n >= 0)) return null;
    const total = critical + high + moderate + low + info;
    if (!Number.isSafeInteger(total) || (counts.total !== undefined && counts.total !== total))
      return null;
    // Both CLIs can return 1 for findings. A nonzero exit without any finding is inconclusive.
    if (result.status !== 0 && !total) return null;
    return { source, critical, high, moderate, low, total };
  } catch {
    // Missing executable or invalid JSON. Do not print potentially sensitive tool output.
    return null;
  }
}

export function checkDependencySecurity(
  root = process.cwd(),
  run = runSync,
): DependencySecurityResult {
  const audit = auditDependencies(root, run);
  if (!audit)
    return {
      compliant: false,
      issues: [
        'Dependency audit unavailable or invalid. Check the lockfile, package manager and registry.',
      ],
    };
  const compliant = audit.high + audit.critical === 0;
  return {
    compliant,
    audit,
    issues: compliant
      ? undefined
      : [
          `${audit.critical} critical + ${audit.high} high severity vulnerabilities found (${audit.total} total)`,
        ],
    recommendations: compliant
      ? undefined
      : ['Review and address all high/critical vulnerabilities'],
  };
}

export function auditExitCode(result: DependencySecurityResult): 0 | 1 | 2 {
  if (!result.audit || result.audit.source === 'none') return 2;
  return result.compliant ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = checkDependencySecurity();
  console.log(JSON.stringify(result, null, 2));
  process.exitCode = auditExitCode(result);
}
