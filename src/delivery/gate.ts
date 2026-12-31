/**
 * delivery/gate.ts — Unified delivery gate.
 *
 * A single executable gate that consolidates the checks that were previously
 * scattered across hooks, lazy steps, and manual scripts. It produces a single
 * PASS/FAIL/BLOCKED/DEGRADED verdict and can be wired into CI and PR as the
 * one required check (`production-gate`).
 *
 * Checks run in parallel (bounded pool) with per-check timeouts, mirroring the
 * existing `prepush-gate.ts` pattern. For local pre-commit/pre-push, lefthook
 * remains the fast path; this gate is the authoritative CI/PR/release gate.
 *
 * Usage:
 *   node --import tsx src/delivery/gate.ts [--stage pre-pr|release|pre-commit|pre-push]
 *                                [--json] [--quiet] [--force] [--only <name>]
 *   node --import tsx src/delivery/gate.ts --list
 */

import { resolve } from 'path';
import { pathToFileURL } from 'url';
import { GateCheckResult, DeliveryGateReport, CheckStatus } from './types.js';
import { gitStatus } from './git-adapter.js';
import { runNpxTsxSync, runSync } from '../core/run-command.js';

const ROOT = resolve(import.meta.dirname, '..', '..');

type GateStage = 'pre-commit' | 'pre-push' | 'pre-pr' | 'release' | 'all';

interface GateDef {
  name: string;
  command: string;
  args: string[];
  timeoutMs: number;
  stage: GateStage;
  blocking: boolean;
  description: string;
}

// ─── Gate definitions ────────────────────────────────────────────────────────
// Invocations mirror .lefthook.yml and package.json scripts. The `pre-pr`
// stage is the authoritative CI `production-gate`.

const GATES: GateDef[] = [
  // ── Pre-commit (fast, local — mirrors lefthook) ───────────────────────────
  {
    name: 'json-lint',
    command: 'tsx',
    args: ['src/tools/json-lint.ts'],
    timeoutMs: 60_000,
    stage: 'pre-commit',
    blocking: true,
    description: 'JSON syntax validation',
  },
  {
    name: 'workflow-lint',
    command: 'tsx',
    args: ['src/review/workflow-lint.ts', '.github/workflows'],
    timeoutMs: 60_000,
    stage: 'pre-commit',
    blocking: true,
    description: 'GitHub workflow lint',
  },
  {
    name: 'lockfile-lint',
    command: 'tsx',
    args: ['src/infrastructure/lockfile-lint-pre-commit.ts'],
    timeoutMs: 60_000,
    stage: 'pre-commit',
    blocking: true,
    description: 'Lockfile consistency check',
  },
  {
    name: 'secretlint',
    command: 'npx',
    args: ['secretlint', '--secretlintrc', '.secretlintrc.json'],
    timeoutMs: 60_000,
    stage: 'pre-commit',
    blocking: true,
    description: 'Secretlint',
  },
  {
    name: 'secret-scanner',
    command: 'tsx',
    args: ['src/security/secret-scanner-cli.ts', '--scan', '.', '--redact'],
    timeoutMs: 120_000,
    stage: 'pre-commit',
    blocking: true,
    description: 'Secret scanner (full repo)',
  },

  // ── Pre-push (heavier, local — mirrors prepush-gate) ──────────────────────
  {
    name: 'typecheck',
    command: 'pnpm',
    args: ['typecheck'],
    timeoutMs: 180_000,
    stage: 'pre-push',
    blocking: true,
    description: 'TypeScript strict typecheck',
  },
  {
    name: 'lint',
    command: 'pnpm',
    args: ['lint'],
    timeoutMs: 120_000,
    stage: 'pre-push',
    blocking: true,
    description: 'ESLint',
  },
  {
    name: 'npm-audit',
    command: 'tsx',
    args: ['src/infrastructure/npm-audit-pre-push.ts', '--AuditLevel', 'moderate'],
    timeoutMs: 120_000,
    stage: 'pre-push',
    blocking: true,
    description: 'npm audit (moderate+)',
  },
  {
    name: 'shell-quoting',
    command: 'npm',
    args: ['run', 'audit:shell-quoting'],
    timeoutMs: 60_000,
    stage: 'pre-push',
    blocking: true,
    description: 'Static shell-quoting audit',
  },
  {
    name: 'ci-static-gates',
    command: 'npm',
    args: ['run', 'ci:static-gates'],
    timeoutMs: 120_000,
    stage: 'pre-push',
    blocking: true,
    description: 'CI static gates',
  },

  // ── Pre-PR (CI production-gate — authoritative) ───────────────────────────
  {
    name: 'typecheck',
    command: 'pnpm',
    args: ['typecheck'],
    timeoutMs: 180_000,
    stage: 'pre-pr',
    blocking: true,
    description: 'TypeScript strict typecheck',
  },
  {
    name: 'lint',
    command: 'pnpm',
    args: ['lint'],
    timeoutMs: 120_000,
    stage: 'pre-pr',
    blocking: true,
    description: 'ESLint',
  },
  {
    name: 'test-config',
    command: 'node',
    args: ['--test', 'tests/config/*.test.ts'],
    timeoutMs: 120_000,
    stage: 'pre-pr',
    blocking: true,
    description: 'Config tests',
  },
  {
    name: 'test-workflows',
    command: 'node',
    args: ['--test', 'tests/workflows/*.test.ts'],
    timeoutMs: 120_000,
    stage: 'pre-pr',
    blocking: true,
    description: 'Workflow tests',
  },
  {
    name: 'test-unit',
    command: 'node',
    args: ['--import', 'tsx', 'src/tools/run-unit-node-tests.ts'],
    timeoutMs: 180_000,
    stage: 'pre-pr',
    blocking: true,
    description: 'Unit tests (node:test specs; vitest specs run in web-check)',
  },
  {
    name: 'web-check',
    command: 'pnpm',
    args: ['web:check'],
    timeoutMs: 180_000,
    stage: 'pre-pr',
    blocking: true,
    description: 'Public-web vitest suite (specs that import vitest)',
  },
  {
    name: 'skill-size-ratchet',
    command: 'node',
    args: ['--import', 'tsx', 'src/tools/check-skill-sizes.ts'],
    timeoutMs: 60_000,
    stage: 'pre-pr',
    blocking: true,
    description: 'SKILL.md size ratchet (no new or worsened size debt)',
  },
  {
    name: 'skill-quality-gate',
    command: 'node',
    args: ['--import', 'tsx', 'src/skills/skill-quality-audit.ts', '--gate'],
    timeoutMs: 120_000,
    stage: 'pre-pr',
    blocking: true,
    description: 'Skill routing/metadata quality gate (EN + ES suites)',
  },
  {
    name: 'skill-triggers-sync',
    command: 'node',
    args: ['--import', 'tsx', 'src/skills/skill-trigger-i18n.ts', '--check'],
    timeoutMs: 60_000,
    stage: 'pre-pr',
    blocking: true,
    description: 'ES trigger lexicon in sync with SKILL.md frontmatter',
  },
  {
    name: 'skill-reference-ratchet',
    command: 'node',
    args: ['--import', 'tsx', 'src/tools/check-skill-references.ts', '--strict'],
    timeoutMs: 60_000,
    stage: 'pre-pr',
    blocking: true,
    description: 'No new dead references/ links in SKILL.md',
  },
  {
    name: 'delegation-config-phantoms',
    command: 'node',
    args: ['--import', 'tsx', 'src/skills/prune-delegation-config.ts', '--check'],
    timeoutMs: 60_000,
    stage: 'pre-pr',
    blocking: true,
    description: 'auto-delegation.json names only skills that exist on disk',
  },
  {
    name: 'scan-secrets',
    command: 'tsx',
    args: ['src/security/secret-scanner-cli.ts', '--scan', '.'],
    timeoutMs: 120_000,
    stage: 'pre-pr',
    blocking: true,
    description: 'Full secret scan',
  },
  {
    name: 'workflow-lint',
    command: 'tsx',
    args: ['src/review/workflow-lint.ts', '.github/workflows'],
    timeoutMs: 60_000,
    stage: 'pre-pr',
    blocking: true,
    description: 'GitHub workflow lint',
  },
  {
    // Moved here from .github/workflows/ci.yml (design-identity job) so the
    // coverage lives in the authoritative `production-gate` job and the
    // workflow file stays byte-identical to upstream. Keeps the workflow
    // scope out of the OAuth credential requirement for pushes.
    name: 'design-surfaces-sync',
    command: 'npm',
    args: ['run', 'design:surfaces:check'],
    timeoutMs: 120_000,
    stage: 'pre-pr',
    blocking: true,
    description: 'Active native design surfaces in sync with canonical assets',
  },
  {
    name: 'docs-presence',
    command: 'npm',
    args: ['run', 'docs:presence:check'],
    timeoutMs: 120_000,
    stage: 'pre-pr',
    blocking: true,
    description: 'Public documentation presence and canonical snapshots',
  },
  {
    name: 'docs-presentations',
    command: 'npm',
    args: ['run', 'docs:presentations:check'],
    timeoutMs: 120_000,
    stage: 'pre-pr',
    blocking: true,
    description: 'Presentation editorial register and source references',
  },
  {
    name: 'sbom-generate',
    command: 'tsx',
    args: ['src/security/generate-sbom.ts', '--output', 'sbom.json', '--format', 'json'],
    timeoutMs: 120_000,
    stage: 'pre-pr',
    blocking: false,
    description: 'Regenerate SBOM',
  },
  {
    name: 'container-scan',
    command: 'tsx',
    args: ['src/security/container-scan.ts', 'scan', '--fail-on', 'high', '--json'],
    timeoutMs: 180_000,
    stage: 'pre-pr',
    blocking: true,
    description: 'Container/artifact vuln scan',
  },

  // ── Release (final, strict) ───────────────────────────────────────────────
  {
    name: 'release-clean-worktree',
    command: 'node',
    args: ['--import', 'tsx', 'src/delivery/gate.ts', '--stage', 'release-clean'],
    timeoutMs: 30_000,
    stage: 'release',
    blocking: true,
    description: 'Verify clean worktree before release',
  },
  {
    name: 'publication-gate-check',
    command: 'tsx',
    args: ['src/review/publication-gates.ts', '--check', 'release'],
    timeoutMs: 30_000,
    stage: 'release',
    blocking: true,
    description: 'Publication gate check',
  },
  {
    name: 'rdd-release-gate',
    command: 'tsx',
    args: ['src/rdd/rdd-gates.ts', 'validate', 'release'],
    timeoutMs: 60_000,
    stage: 'release',
    blocking: true,
    description: 'RDD release gate',
  },
  {
    name: 'provenance-verify',
    command: 'npm',
    args: ['run', 'provenance:verify'],
    timeoutMs: 60_000,
    stage: 'release',
    blocking: true,
    description: 'SLSA provenance verification',
  },
];

// ─── Execution (parallel, bounded pool) ──────────────────────────────────────

function runGate(gate: GateDef): GateCheckResult {
  const start = Date.now();
  const options = { cwd: ROOT, timeout: gate.timeoutMs };
  const r =
    gate.command === 'tsx'
      ? runNpxTsxSync(gate.args[0], gate.args.slice(1), options)
      : runSync(gate.command, gate.args, options);
  const durationMs = Date.now() - start;
  const ok = r.status === 0;
  const status: CheckStatus = ok ? 'pass' : 'fail';
  // Ambos streams al detail (no stderr||stdout): los validadores imprimen los
  // ERRORES por stdout (ej. rdd-gates: "Delivered tree differs...") y el log
  // coloreado por stderr — descartar stdout deja el fallo sin diagnóstico
  // (tests/unit/delivery-gate.test.ts:22 exige que el detail incluya el error).
  const combined = [r.stderr, r.stdout].filter((s) => s && s.trim()).join('\n');
  const detail = ok ? '' : combined.split('\n').slice(-8).join('\n');
  let degraded = false;
  if (!ok && gate.name === 'container-scan') {
    try {
      const scan = JSON.parse(r.stdout) as {
        tool?: string;
        sbom?: string | null;
        vulnerabilities?: unknown[];
      };
      degraded =
        scan.tool === 'none' &&
        scan.sbom === null &&
        Array.isArray(scan.vulnerabilities) &&
        scan.vulnerabilities.length === 0;
    } catch {
      degraded = false;
    }
  }
  return { name: gate.name, status, degraded, durationMs, detail, exitCode: r.status ?? -1 };
}

async function runParallel(gates: GateDef[], concurrency = 4): Promise<GateCheckResult[]> {
  const results: GateCheckResult[] = new Array(gates.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(concurrency, gates.length) }, async () => {
    while (next < gates.length) {
      const idx = next++;
      results[idx] = await Promise.resolve(runGate(gates[idx]));
    }
  });
  await Promise.all(workers);
  return results;
}

export async function runDeliveryGate(opts: {
  stage: GateStage;
  json?: boolean;
  quiet?: boolean;
  force?: boolean;
  changedPaths?: string[];
  only?: string;
}): Promise<DeliveryGateReport> {
  const startedAt = new Date().toISOString();
  const stage = opts.stage;
  let applicable = GATES.filter((g) => g.stage === stage || g.stage === 'all');
  if (opts.only !== undefined) {
    applicable = applicable.filter((g) => g.name === opts.only);
  }

  const empty = applicable.length === 0;
  const results = empty ? [] : await runParallel(applicable, 4);

  const blockingFails = results.filter(
    (r) =>
      r.status === 'fail' && !r.degraded && applicable.find((g) => g.name === r.name)?.blocking,
  );
  const nonBlockingFails = results.filter(
    (r) =>
      r.status === 'fail' && (r.degraded || !applicable.find((g) => g.name === r.name)?.blocking),
  );

  const blocked = empty || blockingFails.length > 0;
  const passed = !blocked;
  const degraded = !blocked && nonBlockingFails.length > 0;

  const finishedAt = new Date().toISOString();
  const summary = empty
    ? 'BLOCKED: no matching checks for this stage and filter'
    : blocked
      ? `BLOCKED: ${blockingFails.length} blocking check(s) failed`
      : degraded
        ? `DEGRADED: ${nonBlockingFails.length} non-blocking check(s) failed`
        : `PASS: all ${results.length} check(s) passed`;

  const report: DeliveryGateReport = {
    runId: `gate-${Date.now().toString(36)}`,
    target: 'develop',
    checks: results,
    passed,
    blocked,
    degraded,
    summary,
    startedAt,
    finishedAt,
  };

  if (opts.json) {
    console.log(JSON.stringify(report, null, 2));
  } else if (!opts.quiet) {
    console.log(`\n=== DELIVERY GATE (${stage}) ===`);
    for (const r of results) {
      const icon =
        r.status === 'pass'
          ? '✅'
          : r.status === 'fail'
            ? '❌'
            : r.status === 'skipped'
              ? '⏭️'
              : '⏳';
      console.log(`${icon} ${r.name.padEnd(28)} ${r.status.padEnd(8)} ${r.durationMs}ms`);
      if (r.detail) console.log(`   ${r.detail.split('\n').slice(0, 3).join('\n   ')}`);
    }
    console.log(`\n${summary}`);
  }

  return report;
}

// ─── CLI ─────────────────────────────────────────────────────────────────────

class InvalidGateArguments extends Error {}
export async function runDeliveryGateCli(args: string[], internal = false): Promise<number> {
  try {
    return await dispatchGate(args, internal);
  } catch (err) {
    console.error(`Gate error: ${(err as Error).message}`);
    return err instanceof InvalidGateArguments ? 2 : 3;
  }
}
async function dispatchGate(args: string[], internal: boolean): Promise<number> {
  let stage: GateStage | 'release-clean' = 'pre-pr';
  let json = false;
  let quiet = false;
  let force = false;
  let only: string | undefined;
  let stageSpecified = false;
  function invalid(): never {
    throw new InvalidGateArguments(
      'Invalid delivery gate arguments. Use --list to inspect available checks.',
    );
  }
  function valueAt(i: number): string {
    const value = args[i];
    if (!value?.trim() || value.startsWith('-')) invalid();
    return value;
  }
  if (args.length === 1 && args[0] === '--list') {
    console.log('Available gates:');
    for (const g of GATES) console.log(`  ${g.name.padEnd(28)} [${g.stage}] ${g.description}`);
    return 0;
  }

  for (let i = 0; i < args.length; i++) {
    switch (args[i]) {
      case '--stage':
        if (stageSpecified) invalid();
        stageSpecified = true;
        stage = valueAt(++i) as GateStage | 'release-clean';
        break;
      case '--json':
        json = true;
        break;
      case '--quiet':
        quiet = true;
        break;
      case '--force':
        force = true;
        break;
      case '--only':
        if (only !== undefined) invalid();
        only = valueAt(++i);
        break;
      default:
        invalid();
    }
  }

  // Special internal stage: release-clean (worktree check)
  if (stage === 'release-clean') {
    if (!internal || only !== undefined) invalid();
    const status = gitStatus();
    if (!status.clean) {
      console.error(
        `Worktree not clean. Dirty: ${status.dirty.join(', ')}. Untracked: ${status.untracked.join(', ')}`,
      );
      return 1;
    }
    console.log('Worktree clean');
    return 0;
  }

  const report = await runDeliveryGate({ stage, json, quiet, force, only });
  return report.blocked ? 1 : 0;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void runDeliveryGateCli(process.argv.slice(2), true).then((code) => process.exit(code));
}
