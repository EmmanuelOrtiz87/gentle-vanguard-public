#!/usr/bin/env node
/**
 * stack-verify.ts — Comprehensive Stack Verification Orchestrator
 *
 * Validates the ENTIRE Gentle-Vanguard stack in 5 layers:
 *   Layer 1: Machine Dependencies (via dependency-validator.ts)
 *   Layer 2: Stack Platform Components (Nexus, Graphify, Obsidian, MCP, etc.)
 *   Layer 3: Running Services (WS server, Vite, Presentations)
 *   Layer 4: Integrity Checks (Engram doctor, Nexus DB)
 *   Layer 5: Apps audit (typecheck + test de cada apps/* — Layer nueva 2026-09-30)
 *
 * Usage:
 *   npx tsx src/stack-verify.ts              # full verification
 *   npx tsx src/stack-verify.ts --quick      # skip service checks
 *   npx tsx src/stack-verify.ts --json       # machine-readable output
 *   npx tsx src/stack-verify.ts --fix        # attempt to fix failures
 *   npx tsx src/stack-verify.ts --skip-apps  # skip Layer 5 (auditoria por app)
 */

import { z } from 'zod';
import { runSync } from '../core/run-command.js';
import { isOnDemand } from '../core/app-keepalive-policy.js';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

// ─── Types ────────────────────────────────────────────────────────────

export interface CheckResult {
  name: string;
  layer: 'deps' | 'platform' | 'services' | 'integrity' | 'apps';
  status: 'PASS' | 'WARN' | 'FAIL' | 'SKIP';
  message: string;
  fixCmd?: string;
  step?: string;
  durationMs?: number;
  reason?: string;
  exitStatus?: number | null;
  signal?: string | null;
}

interface VerificationReport {
  timestamp: string;
  platform: string;
  total: number;
  passed: number;
  warned: number;
  failed: number;
  skipped: number;
  results: CheckResult[];
}

// ─── Platform Detection ───────────────────────────────────────────────

const PLATFORM: string =
  process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'macos' : 'linux';
const ROOT = resolve(process.cwd());

// ─── Color ────────────────────────────────────────────────────────────

const C = {
  green: (s: string) => `\x1b[32m${s}\x1b[0m`,
  red: (s: string) => `\x1b[31m${s}\x1b[0m`,
  yellow: (s: string) => `\x1b[33m${s}\x1b[0m`,
  cyan: (s: string) => `\x1b[36m${s}\x1b[0m`,
  dim: (s: string) => `\x1b[90m${s}\x1b[0m`,
  bold: (s: string) => `\x1b[1m${s}\x1b[0m`,
};

// ─── Helper ───────────────────────────────────────────────────────────

function run(
  cmd: string,
  args: string[],
  timeoutMs?: number,
): { stdout: string; stderr: string; status: number | null } {
  try {
    const r = runSync(cmd, args, { stdio: 'pipe', timeout: timeoutMs ?? 30000 });
    return { stdout: r.stdout.trim(), stderr: r.stderr.trim(), status: r.status };
  } catch {
    return { stdout: '', stderr: '', status: -1 };
  }
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`${label} timed out after ${timeoutMs}ms`)),
          timeoutMs,
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function pingPort(port: number): boolean {
  try {
    const r = run('node', [
      '-e',
      `
      const net = require('net');
      const s = net.connect(${port}, '127.0.0.1', () => { s.end(); process.exit(0); });
      s.on('error', () => process.exit(1));
    `,
    ]);
    return r.status === 0;
  } catch {
    return false;
  }
}

function isEngramMcpRunning(): boolean {
  if (process.platform !== 'win32') return false;
  try {
    const r = run('tasklist', [], 3000);
    return r.stdout.toLowerCase().includes('engram.exe');
  } catch {
    return false;
  }
}

// ─── Layer 1: Machine Dependencies ────────────────────────────────────

async function checkDeps(results: CheckResult[], quick = false): Promise<void> {
  results.push({
    name: 'Machine Dependencies',
    layer: 'deps',
    status: 'SKIP',
    message: 'Running dependency validator...',
  });

  try {
    // Import the validator directly — most reliable approach
    const { getDeps, validateAll } = await import('../infrastructure/dependency-validator.js');
    const deps = getDeps();
    // Quick mode must not spawn legacy detail commands (some older Windows
    // entries use cmd /c). Existence and version checks remain authoritative.
    const checks = quick ? deps.map((dep) => ({ ...dep, detailCmd: undefined })) : deps;
    const depResults = await withTimeout(validateAll(checks), 30_000, 'dependency validation');
    const passed = depResults.filter((r) => r.status === 'PASS').length;
    const warned = depResults.filter((r) => r.status === 'WARN').length;
    const failed = depResults.filter((r) => r.status === 'FAIL').length;

    const lastResult = results[results.length - 1];
    lastResult.message = `${passed} PASS / ${warned} WARN / ${failed} FAIL`;
    lastResult.status = failed > 0 ? 'FAIL' : warned > 0 ? 'WARN' : 'PASS';
  } catch (err) {
    const lastResult = results[results.length - 1];
    lastResult.message = `Failed to run validator: ${(err as Error).message}`;
    lastResult.status = 'WARN';
  }
}

// ─── Layer 2: Platform Components ─────────────────────────────────────

export function checkPlatform(results: CheckResult[]): void {
  const gitHooksDirectory = run('git', ['rev-parse', '--git-path', 'hooks']);
  const lefthookPath =
    gitHooksDirectory.status === 0 && gitHooksDirectory.stdout
      ? relative(ROOT, resolve(ROOT, gitHooksDirectory.stdout, 'pre-commit'))
      : '.git/hooks/pre-commit';

  const checks: {
    name: string;
    path: string;
    isDir?: boolean;
    detail?: string;
    fix?: string;
    optional?: boolean;
  }[] = [
    {
      name: 'Nexus DB',
      path: '.runtime/gentle-vanguard.db',
      detail: 'SQLite operational DB',
      fix: 'npm run db:init',
    },
    {
      name: 'Graphify Graph',
      path: 'graphify-out/graph.json',
      fix: 'npm run graphify -- update .',
    },
    {
      name: 'Obsidian Vault',
      path: 'knowledge-base',
      isDir: true,
      detail: 'Knowledge management KB',
      fix: 'mkdir -p knowledge-base/04-sessions',
    },
    {
      name: 'OpenCode Config',
      path: 'opencode.json',
      detail: 'Agent & MCP configuration',
      fix: 'npx opencode init',
    },
    {
      name: 'Canonical Skills',
      path: 'skills',
      isDir: true,
      fix: 'Add reviewed skills under skills/ and run npm run skills:governance:audit',
    },
    {
      name: 'MCP Registry',
      path: 'config/mcp-registry.json',
      detail: 'MCP server definitions',
    },
    {
      name: 'Session Pipeline',
      path: 'config/session-autostart.config.json',
      detail: '53-step autostart config',
    },
    {
      name: 'Security Policies',
      path: 'config/security-policy.json',
      detail: 'Encryption & auth config',
    },
    {
      name: 'Lefthook Hooks',
      path: lefthookPath,
      detail: 'Git validation hooks',
      fix: 'npx lefthook install',
      optional: true,
    },
    {
      name: 'Lefthook Config',
      path: '.lefthook.yml',
      detail: 'Hook definitions YAML',
    },
    {
      name: 'pnpm Lockfile',
      path: 'pnpm-lock.yaml',
      detail: 'Reproducible installs',
      fix: 'pnpm install',
    },
    {
      name: 'node_modules',
      path: 'node_modules',
      isDir: true,
      detail: 'Installed packages',
      fix: 'pnpm install',
    },
  ];

  for (const check of checks) {
    const absPath = join(ROOT, check.path);
    const found = check.isDir
      ? existsSync(absPath) && statSync(absPath).isDirectory()
      : existsSync(absPath);

    if (found) {
      let message = check.detail ?? (check.isDir ? 'Directory exists' : 'File exists');
      // Get file size for significant files
      if (!check.isDir && ['Nexus DB', 'Graphify Graph'].includes(check.name)) {
        try {
          const size = statSync(absPath).size;
          const sizeStr =
            size > 1024 * 1024
              ? `${(size / 1024 / 1024).toFixed(1)} MB`
              : size > 1024
                ? `${(size / 1024).toFixed(1)} KB`
                : `${size} B`;
          message += ` (${sizeStr})`;
        } catch {}
      }
      // Get node/edge count for graph
      if (check.name === 'Graphify Graph' && found) {
        try {
          const r = run('node', [
            '-e',
            `const f=require('fs');const j=JSON.parse(f.readFileSync('graphify-out/graph.json','utf8'));console.log((j.nodes||[]).length+' nodes, '+(j.links||[]).length+' edges')`,
          ]);
          if (r.status === 0 && r.stdout) message = r.stdout;
        } catch {}
      }
      // The autostart step count is a FACT: hardcoding "53-step" made a PASS
      // assert a false number (the config has 131 steps). Derived, never typed —
      // a PASS with a stale figure is the same lie the decks gate punishes.
      if (check.name === 'Session Pipeline' && found) {
        try {
          const cfg = JSON.parse(readFileSync(absPath, 'utf8')) as {
            pipeline?: { steps?: unknown[] };
          };
          const steps = cfg.pipeline?.steps?.length;
          if (typeof steps === 'number') message = `${steps}-step autostart config`;
        } catch {}
      }
      results.push({ name: check.name, layer: 'platform', status: 'PASS', message });
    } else {
      const fixMsg = check.fix ? `Try: ${check.fix}` : 'File/directory missing';
      const status = check.optional ? 'WARN' : 'FAIL';
      results.push({
        name: check.name,
        layer: 'platform',
        status,
        message: `Missing — ${fixMsg}`,
        fixCmd: check.fix,
      });
    }
  }
}

// ─── Layer 3: Running Services ────────────────────────────────────────

export function checkServices(results: CheckResult[]): void {
  // Dashboard WS Server (port 8080 typical)
  const wsPort = parseInt(process.env.WS_PORT ?? '8080', 10);
  const wsOk = pingPort(wsPort);
  const wsOnDemand = isOnDemand('dashboard', ROOT);
  results.push({
    name: `WS Server (:${wsPort})`,
    layer: 'services',
    status: wsOk ? 'PASS' : wsOnDemand ? 'SKIP' : 'WARN',
    message: wsOk
      ? `Responding on port ${wsPort}`
      : wsOnDemand
        ? 'Not running (dashboard is on-demand)'
        : 'Not reachable (may not be started)',
    fixCmd: wsOnDemand ? undefined : 'npm run dashboard:server',
  });

  // Vite Dev Server (port 5173 typical)
  const vitePort = parseInt(process.env.VITE_DEV_PORT ?? '5173', 10);
  const viteOk = pingPort(vitePort);
  results.push({
    name: `Vite Dev Server (:${vitePort})`,
    layer: 'services',
    status: viteOk ? 'PASS' : 'SKIP',
    message: viteOk ? `Responding on port ${vitePort}` : 'Not running (development only)',
  });

  // Presentations Server (port 3000 typical)
  const presOk = pingPort(3000);
  results.push({
    name: 'Presentations (:3000)',
    layer: 'services',
    status: presOk ? 'PASS' : 'SKIP',
    message: presOk ? 'Responding on port 3000' : 'Not running (optional)',
  });
}

// ─── Layer 4: Integrity Checks ────────────────────────────────────────

const count = z.number().int().nonnegative();
const universalReport = z
  .object({
    status: z.enum(['pass', 'warn', 'fail']),
    summary: z.object({
      total: count.positive(),
      passed: count,
      warned: count,
      failed: count,
      unverified: count,
    }),
    results: z.array(z.object({ status: z.enum(['pass', 'warn', 'fail', 'unverified']) })),
  })
  .refine(
    ({ status, summary, results }) =>
      summary.total === results.length &&
      summary.passed === results.filter((r) => r.status === 'pass').length &&
      summary.warned === results.filter((r) => r.status === 'warn').length &&
      summary.failed === results.filter((r) => r.status === 'fail').length &&
      summary.unverified === results.filter((r) => r.status === 'unverified').length &&
      status === (summary.failed ? 'fail' : summary.warned ? 'warn' : 'pass'),
  );

/** A valid-looking stdout never overrides process failure. Keep the quick path deferred. */
export function runIntegrityCheck(step: 'typecheck' | 'universal', execute = runSync): CheckResult {
  const ts = step === 'typecheck';
  const args = ts
    ? [resolve(ROOT, 'node_modules/typescript/bin/tsc'), '--noEmit']
    : ['--import', 'tsx', 'src/quality/universal-quality-gate.ts'];
  const start = performance.now();
  const r = execute(process.execPath, args, { stdio: 'pipe', timeout: 30_000 });
  const durationMs = Math.round(performance.now() - start);
  const code = (r.error as NodeJS.ErrnoException | null)?.code;
  const result = (status: CheckResult['status'], reason: string, detail = reason): CheckResult => ({
    name: ts ? 'TypeScript Typecheck' : 'Universal Quality Gate',
    layer: 'integrity',
    status,
    step,
    durationMs,
    reason,
    exitStatus: r.status,
    signal: r.signal,
    message:
      detail +
      ' (' +
      durationMs +
      ' ms, exit ' +
      r.status +
      (r.signal ? ', ' + r.signal : '') +
      ')',
    fixCmd:
      status === 'FAIL' ? (ts ? 'npm run typecheck' : 'npm run quality:universal') : undefined,
  });
  if (r.error)
    return result('FAIL', code === 'ETIMEDOUT' ? 'timeout' : (code ?? 'execution-error'));
  if (r.signal || r.status === null) return result('FAIL', r.signal ? 'signal' : 'missing-status');
  if (ts) {
    const errors = ((r.stdout + '\n' + r.stderr).match(/error TS\d+/g) ?? []).length;
    if (errors) return result('FAIL', 'diagnostics', errors + ' TypeScript error(s)');
    return r.status === 0 ? result('PASS', 'ok', '0 errors') : result('FAIL', 'nonzero-exit');
  }
  if (!r.stdout.trim()) return result('FAIL', r.status !== 0 ? 'nonzero-exit' : 'empty-report');
  let parsed: unknown;
  try {
    parsed = JSON.parse(r.stdout);
  } catch {
    return result('FAIL', 'invalid-json');
  }
  const gate = universalReport.safeParse(parsed);
  if (!gate.success) return result('FAIL', 'invalid-report');
  const { status, summary } = gate.data;
  if (r.status !== 0 && status !== 'fail') return result('FAIL', 'nonzero-exit');
  return result(
    status === 'fail' ? 'FAIL' : status === 'warn' ? 'WARN' : 'PASS',
    status,
    summary.passed + '/' + summary.total + ' controls passed',
  );
}

export function checkDoctor(quick: boolean, execute = runSync): CheckResult {
  const start = performance.now();
  const r = execute('engram', ['doctor', '--json'], {
    stdio: 'pipe',
    timeout: quick ? 3000 : 8000,
  });
  function outcome(status: CheckResult['status'], reason: string): CheckResult {
    return {
      name: 'Engram Memory',
      layer: 'integrity',
      step: 'doctor',
      status,
      reason,
      message: 'Engram doctor · ' + reason,
      durationMs: Math.round(performance.now() - start),
      exitStatus: r.status,
      signal: r.signal,
    };
  }
  if (r.error || r.signal || r.status !== 0)
    return outcome('WARN', (r.error as NodeJS.ErrnoException | null)?.code ?? 'execution-failed');
  let parsed: unknown;
  try {
    parsed = JSON.parse(r.stdout);
  } catch {
    return outcome('WARN', 'invalid-json');
  }
  const report = z
    .object({
      status: z.string(),
      summary: z.object({
        total: count.positive(),
        ok: count,
        warnings: count,
        blocked: count,
        errors: count,
      }),
    })
    .safeParse(parsed);
  if (!report.success) return outcome('WARN', 'invalid-report');
  const { status, summary: s } = report.data;
  if (s.total !== s.ok + s.warnings + s.blocked + s.errors)
    return outcome('WARN', 'invalid-counts');
  return status === 'ok' && s.total === s.ok
    ? outcome('PASS', 'ok')
    : outcome(
        'WARN',
        s.ok +
          '/' +
          s.total +
          ' ok, ' +
          s.warnings +
          ' warnings, ' +
          s.blocked +
          ' blocked, ' +
          s.errors +
          ' errors',
      );
}
async function checkIntegrity(results: CheckResult[], quick = false): Promise<void> {
  // Engram Doctor
  if (isEngramMcpRunning()) {
    results.push({
      name: 'Engram Memory',
      layer: 'integrity',
      status: 'SKIP',
      message: 'MCP server active (CLI doctor skipped to avoid DB lock)',
    });
  } else results.push(checkDoctor(quick));

  // Nexus DB Integrity — check DB file exists and is valid
  try {
    const dbPath = join(ROOT, '.runtime/gentle-vanguard.db');
    if (existsSync(dbPath)) {
      const r = run('node', [
        '-e',
        `
        const fs = require('fs');
        const path = '.runtime/gentle-vanguard.db';
        try {
          const size = fs.statSync(path).size;
          const ok = fs.readFileSync(path, 'utf-8').length > 0;
          // quick integrity: try reading first bytes
          const fd = fs.openSync(path, 'r');
          const buf = Buffer.alloc(16);
          fs.readSync(fd, buf, 0, 16, 0);
          fs.closeSync(fd);
          const isSQLite = buf[0] === 0x53 && buf[1] === 0x51 && buf[2] === 0x4C; // 'SQL'
          console.log(isSQLite ? 'OK' : 'CORRUPT');
        } catch(e) { console.log('ERROR: '+e.message); }
      `,
      ]);
      const dbOk = r.status === 0 && r.stdout.trim() === 'OK';
      results.push({
        name: 'Nexus DB Integrity',
        layer: 'integrity',
        status: dbOk ? 'PASS' : 'WARN',
        message: dbOk ? 'SQLite DB valid' : `DB check: ${r.stdout.slice(0, 60)}`,
        fixCmd: !dbOk ? 'npm run db:init' : undefined,
      });
    } else {
      results.push({
        name: 'Nexus DB Integrity',
        layer: 'integrity',
        status: 'FAIL',
        message: 'Nexus DB not found',
        fixCmd: 'npm run db:init',
      });
    }
  } catch {
    results.push({
      name: 'Nexus DB Integrity',
      layer: 'integrity',
      status: 'WARN',
      message: 'Could not check DB integrity',
    });
  }

  // TypeScript typecheck. The quick verifier reports that this heavyweight
  // check is intentionally delegated to the dedicated typecheck command.
  if (quick) {
    results.push({
      name: 'TypeScript Typecheck',
      layer: 'integrity',
      status: 'SKIP',
      message: 'Deferred in quick mode (run npm run typecheck)',
      fixCmd: 'npm run typecheck',
    });
  } else results.push(runIntegrityCheck('typecheck'));

  // Universal Quality Gate — composes the existing lifecycle controls across
  // software and non-software surfaces, so stack verification remains the
  // single operational entry point for the whole platform.
  if (quick) {
    results.push({
      name: 'Universal Quality Gate',
      layer: 'integrity',
      status: 'SKIP',
      message: 'Deferred in quick mode (run npm run quality:universal)',
      fixCmd: 'npm run quality:universal',
    });
  } else results.push(runIntegrityCheck('universal'));
}

// ─── Reporter ─────────────────────────────────────────────────────────

/**
 * Plan de capas a imprimir, derivado de los results.
 *
 * Por que existe como funcion pura: la version anterior tenia la lista hardcodeada
 * con 4 capas mientras `CheckResult.layer` admitia 5. Los FAIL de `apps` se
 * contaban en el resumen y nunca se imprimian — el footer decia "Some checks
 * failed" sin decir cuales. Un FAIL invisible es indistinguible de un flake
 * (NORMATIVA-VERIFICACIONES-STACK §2 causa 2 y §4.2: todo gate imprime su
 * resultado legible). `tests/unit/stack-verify-layer-plan.test.ts` la cubre con
 * contratest: si vuelve a faltar una capa, el test falla.
 */
export function layerPlan(results: CheckResult[]): { key: CheckResult['layer']; label: string }[] {
  const knownLayers: { key: CheckResult['layer']; label: string }[] = [
    { key: 'deps', label: 'MACHINE DEPENDENCIES' },
    { key: 'platform', label: 'STACK PLATFORM' },
    { key: 'services', label: 'RUNNING SERVICES' },
    { key: 'integrity', label: 'INTEGRITY CHECKS' },
    { key: 'apps', label: 'APPS (typecheck / test / build)' },
  ];
  const presentLayers = [...new Set(results.map((r) => r.layer))];
  return [
    ...knownLayers.filter((l) => presentLayers.includes(l.key)),
    // Capa que el dia de mañana agregue otro modulo: se imprime igual, con su key
    // como label. Nunca se descarta un result por no estar en la lista conocida.
    ...presentLayers
      .filter((key) => !knownLayers.some((l) => l.key === key))
      .map((key) => ({ key, label: String(key).toUpperCase() })),
  ];
}

function printReport(results: CheckResult[], json: boolean): VerificationReport {
  const report: VerificationReport = {
    timestamp: new Date().toISOString(),
    platform: PLATFORM,
    total: 0,
    passed: 0,
    warned: 0,
    failed: 0,
    skipped: 0,
    results,
  };

  for (const r of results) {
    report.total++;
    if (r.status === 'PASS') report.passed++;
    else if (r.status === 'WARN') report.warned++;
    else if (r.status === 'FAIL') report.failed++;
    else report.skipped++;
  }

  if (json) {
    console.log(JSON.stringify(report, null, 2));
    return report;
  }

  // ── HEADER ──
  console.log(C.bold(C.cyan('\n╔════════════════════════════════════════════════════════════╗')));
  console.log(C.bold(C.cyan('║         Gentle-Vanguard Stack Verification                ║')));
  console.log(C.bold(C.cyan('╚════════════════════════════════════════════════════════════╝')));
  console.log(`  ${C.dim(`Platform: ${PLATFORM}  |  ${report.timestamp}`)}`);
  console.log('');

  // ── LAYERS ──
  const layers = layerPlan(results);

  for (const layer of layers) {
    const items = results.filter((r) => r.layer === layer.key);
    if (items.length === 0) continue;
    console.log(C.bold(C.cyan(`  ── ${layer.label} ──`)));

    for (const item of items) {
      const icon =
        item.status === 'PASS'
          ? C.green('✔')
          : item.status === 'WARN'
            ? C.yellow('⚠')
            : item.status === 'FAIL'
              ? C.red('✘')
              : C.dim('−');
      const msg = item.status === 'PASS' ? C.dim(item.message) : item.message;
      console.log(`  ${icon} ${item.name.padEnd(24)} ${msg}`);
      if (item.status === 'FAIL' && item.fixCmd) {
        console.log(`     ${C.yellow('→')} ${C.dim(item.fixCmd)}`);
      }
    }
    console.log('');
  }

  // ── SUMMARY ──
  // Bloque de fallos explicito: el footer nunca puede decir "algo fallo" sin decir
  // QUE fallo. Es la garantia que el conteo por capas no da si una capa nueva
  // aparece sin label.
  if (report.failed > 0) {
    console.log(C.bold(C.red('  ── FALLOS ──')));
    for (const item of results.filter((r) => r.status === 'FAIL')) {
      console.log(`  ${C.red('✘')} ${item.name}: ${item.message}`);
      if (item.fixCmd) console.log(`     ${C.yellow('→')} ${C.dim(item.fixCmd)}`);
    }
    console.log('');
  }

  console.log(
    C.bold(
      `  ${C.cyan('═══')} ${C.green(`${report.passed} PASS`)} | ${C.yellow(`${report.warned} WARN`)} | ${report.failed > 0 ? C.red(`${report.failed} FAIL`) : `${report.failed} FAIL`} | ${C.dim(`${report.skipped} SKIP`)} | ${report.total} total ${C.cyan('═══')}`,
    ),
  );

  if (report.failed > 0) {
    console.log(C.red('\n  ✘ Some checks failed. Run with --fix to attempt auto-recovery.'));
    console.log(C.yellow('  ✘ Or run: npx tsx src/stack-verify.ts --fix'));
  }
  if (report.warned > 0) {
    console.log(C.yellow('  ⚠ Some items need attention (non-critical).'));
  }

  return report;
}

// ─── Auto-fix attempt ─────────────────────────────────────────────────

async function autoFix(results: CheckResult[], log: (message: string) => void): Promise<number> {
  const fixable = results.filter((r) => r.status === 'FAIL' && r.fixCmd);
  if (fixable.length === 0) {
    log(C.green('\n  ✓ No fixable failures found.'));
    return 0;
  }

  log(C.cyan(`\n  Attempting to fix ${fixable.length} failure(s)...\n`));
  let fixed = 0;

  for (const item of fixable) {
    if (!item.fixCmd) continue;
    log(`  ${C.yellow('→')} Fixing: ${item.name} (${item.fixCmd})`);
    try {
      const parts = item.fixCmd.split(/\s+/);
      const r = runSync(parts[0], parts.slice(1), { stdio: 'pipe', timeout: 60000 });
      if (r.status === 0) {
        log(`    ${C.green('✔')} Fixed successfully`);
        fixed++;
      } else {
        log(`    ${C.red('✘')} Failed: ${(r.stderr || r.stdout || 'unknown error').slice(0, 200)}`);
      }
    } catch (err) {
      log(`    ${C.red('✘')} Error: ${(err as Error).message}`);
    }
  }

  log(C.cyan(`\n  Fixed ${fixed}/${fixable.length} failures. Re-run without --fix to verify.`));
  return fixable.length - fixed;
}

// ─── Layer 5: Apps Audit ──────────────────────────────────────────────

/**
 * Comando de arreglo derivado del check que fallo.
 *
 * El fixCmd anterior era `npm run typecheck` para CUALQUIER fallo de la app:
 * con un test rojo te mandaba a correr el typecheck (que puede estar verde y no
 * te dice nada), y en apps sin `package.json` (command-center) el comando ni
 * existe. Un hint que no reproduce el fallo es peor que ninguno: manda a mirar
 * el lugar equivocado.
 */
export function appFixCommand(
  app: string,
  failedKinds: string[],
  hasPackageJson: boolean,
): string | undefined {
  if (failedKinds.length === 0) return undefined;
  const kinds = [...new Set(failedKinds)];
  if (!hasPackageJson) {
    // Sin package.json no hay script que correr: el runner real esta declarado
    // en el contrato de la app (nativeTestSuites).
    return `cd apps/${app} && runner declarado en config/app-validation-contracts.json (nativeTestSuites["${app}"])`;
  }
  const SCRIPT: Record<string, string> = {
    typecheck: 'npm run typecheck',
    test: 'npm test',
    lint: 'npm run lint',
    build: 'npm run build',
  };
  const cmds = kinds.map((k) => SCRIPT[k]).filter((v): v is string => Boolean(v));
  if (cmds.length === 0) return undefined;
  return `cd apps/${app} && ${cmds.join(' && ')}`;
}

async function checkApps(results: CheckResult[]): Promise<void> {
  // Lazy import para no acoplar el modulo al startup del orquestador.
  const { auditApps } = await import('./stack-audit-apps.js');
  const audits = await auditApps({
    only: ['typecheck', 'test', 'build'],
    progress: (message) => console.error(message),
  });

  const passed = audits.filter((a) => a.status === 'PASS').length;
  const warned = audits.filter((a) => a.status === 'WARN').length;
  const failed = audits.filter((a) => a.status === 'FAIL').length;

  results.push({
    name: 'Apps audit',
    layer: 'apps',
    status: failed > 0 ? 'FAIL' : warned > 0 ? 'WARN' : 'PASS',
    message: `${audits.length} apps, ${passed} PASS / ${warned} WARN / ${failed} FAIL`,
  });

  for (const a of audits) {
    if (a.status === 'PASS') continue; // Solo reportamos WARN/FAIL para no inflar el output
    const failDetail = a.checks
      .filter((c) => c.status === 'FAIL')
      .map((c) => `${c.kind}: ${c.message.slice(0, 80)}`)
      .join(' | ');
    const checkDetail = a.checks
      .filter((c) => c.status === 'SKIP')
      .map((c) => `${c.kind}: ${c.message.slice(0, 80)}`)
      .join(' | ');
    const omissionDetail = a.omissions
      .map((omission) => `${omission.script}: ${omission.reason}`)
      .join(' | ');
    results.push({
      name: `app:${a.app}`,
      layer: 'apps',
      status: a.status,
      message:
        failDetail ||
        [checkDetail, omissionDetail].filter(Boolean).join(' | ') ||
        a.checks.map((c) => `${c.kind}=${c.status}`).join(' '),
      fixCmd:
        a.status === 'FAIL'
          ? appFixCommand(
              a.app,
              a.checks.filter((c) => c.status === 'FAIL').map((c) => c.kind),
              existsSync(join(ROOT, 'apps', a.app, 'package.json')),
            )
          : undefined,
    });
  }
}

// ─── Main ─────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const quick = args.includes('--quick') || args.includes('-q');
  const json = args.includes('--json') || args.includes('-j');
  const fix = args.includes('--fix') || args.includes('-f');
  // Quick is a bounded smoke check; the per-app typecheck/test/build audit is
  // minutes-to-hours long and made `stack:verify --quick` time out. Opt back in
  // with --apps.
  const skipApps = args.includes('--skip-apps') || (quick && !args.includes('--apps'));

  const results: CheckResult[] = [];

  const progress = json ? console.error : console.log;
  progress(C.bold(C.cyan('\n  🔍 Running full stack verification...')));

  // Layer 1: Machine Dependencies
  await checkDeps(results, quick);

  // Layer 2: Platform Components
  checkPlatform(results);

  // Layer 3: Running Services (skip in quick mode)
  if (!quick) {
    checkServices(results);
  }

  // Layer 4: Integrity Checks
  await checkIntegrity(results, quick);

  // Layer 5: Apps audit (skip con --skip-apps o en modo quick)
  if (!skipApps) {
    await checkApps(results);
  } else {
    progress('  [SKIP] Apps audit (quick mode or --skip-apps; use --apps to force)');
  }

  // Report
  const report = printReport(results, json);

  // Auto-fix if requested
  let remainingFailures = report.failed;
  if (fix && report.failed > 0) {
    remainingFailures = await autoFix(results, progress);
  }

  process.exitCode = remainingFailures > 0 ? 1 : 0;
}

// Guard de invocacion directa: sin esto, CUALQUIER import del modulo dispara la
// verificacion completa (medido: 329 s de suite por importar `layerPlan` en un test).
// Mismo patron que mcp-doctor/ollama-doctor.
const invokedDirectly = process.argv[1]?.replace(/\\/g, '/').endsWith('stack-verify.ts') ?? false;
if (invokedDirectly) {
  main().catch((err) => {
    console.error(C.red(`\n  FATAL: ${err.message}`));
    process.exit(2);
  });
}
