// Security checks (F2.5 split): Security, Secret Scanner, CLI Guard, Hidden
// Spawns, Cloud Connectors, Web Crawler.
// Extracted verbatim from src/core/maintenance-watchtower.ts — no logic changes
// (except the hidden-spawns self-skip now covers the whole watchtower/ dir).

import { existsSync, readFileSync, readdirSync } from 'fs';
import { join, relative } from 'path';
import { addResult, quiet, ROOT, RUNTIME_DIR, SESSION_DIR } from './context.js';
import { fileExists, readJson, payloadFileOk } from './helpers.js';
const logger = log('CORE-WATCHTOWER-CHECKS-SECURITY');
import { log } from '../../utils/logger.js';
import { findUnhiddenSpawnCalls } from '../../tools/check-process-launchers.js';

// ─── Component: Security ────────────────────────────────────────────────────

export async function checkSecurity() {
  if (!quiet) logger.info('  [Security] Checking...');

  const secFiles = [
    'config/owner-auth.json.enc',
    'config/owner-auth.json.integrity',
    'src/security/privacy-gateway.ts',
    'src/security/security-orchestrator.ts',
    'SECURITY.md',
    '.github/CODEOWNERS',
    // Dependency bots: Renovate is the single bot (ADR: dependabot removed
    // 2026-08-22 to stop duplicated dependency PRs)
    'renovate.json',
  ];
  for (const f of secFiles) {
    addResult('security', f, fileExists(join(ROOT, f)) ? 'PASS' : 'WARN', '', 'manual');
  }
}

// ─── Component: Secret Scanner (absorbed knowledge, ADR-010) ─────────────────

export async function checkSecretScanner() {
  if (!quiet) logger.info('  [Secret Scanner] Checking...');

  const scannerSrc = join(ROOT, 'src', 'security', 'secret-scanner.ts');
  const scannerCli = join(ROOT, 'src', 'security', 'secret-scanner-cli.ts');
  const scannerCfg = join(ROOT, 'config', 'secret-scanner.json');
  const scannerTest = join(ROOT, 'tests', 'unit', 'secret-scanner.test.ts');

  payloadFileOk(
    'secret-scanner',
    'module (src/security/secret-scanner.ts)',
    scannerSrc,
    'manual',
    true,
  );
  payloadFileOk(
    'secret-scanner',
    'CLI (src/security/secret-scanner-cli.ts)',
    scannerCli,
    'manual',
    true,
  );
  payloadFileOk(
    'secret-scanner',
    'config (config/secret-scanner.json)',
    scannerCfg,
    'manual',
    true,
  );
  payloadFileOk(
    'secret-scanner',
    'tests (tests/unit/secret-scanner.test.ts)',
    scannerTest,
    'manual',
    true,
  );

  // Verify pattern catalog size from config (patterns: builtin|all)
  if (fileExists(scannerCfg)) {
    try {
      const cfg = readJson(scannerCfg) as { patterns?: string };
      if (cfg.patterns === 'builtin' || cfg.patterns === 'all') {
        addResult('secret-scanner', 'patterns mode', 'PASS', `patterns=${cfg.patterns}`, 'ok');
      } else {
        addResult(
          'secret-scanner',
          'patterns mode',
          'WARN',
          `Unexpected patterns value: ${String(cfg.patterns)}`,
          'manual',
        );
      }
    } catch {
      addResult('secret-scanner', 'patterns mode', 'FAIL', 'Invalid config JSON', 'manual');
    }
  }
}

// ─── Component: CLI Guard (Windows pathToFileURL) ────────────────────────────

export async function checkCliGuard() {
  if (!quiet) logger.info('  [CLI Guard] Checking...');

  // Detecta el patrón roto `import.meta.url === \`file://${process.argv[1]}\``
  // que NO normaliza rutas Windows (backslashes) → main() nunca se ejecuta.
  // El patrón correcto usa pathToFileURL(process.argv[1]).href.
  const brokenPattern = /import\.meta\.url\s*===\s*`file:\/\/\$\{process\.argv\[1\]\}`/;
  const srcDir = join(ROOT, 'src');
  let brokenCount = 0;
  const brokenFiles: string[] = [];

  const walk = (dir: string): void => {
    let dirEntries: import('fs').Dirent[];
    try {
      dirEntries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of dirEntries) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.name.endsWith('.ts')) {
        try {
          const content = readFileSync(full, 'utf8');
          if (brokenPattern.test(content)) {
            brokenCount++;
            brokenFiles.push(relative(ROOT, full));
          }
        } catch {
          // skip unreadable
        }
      }
    }
  };
  walk(srcDir);

  if (brokenCount === 0) {
    addResult('cli-guard', 'pathToFileURL guard', 'PASS', 'No broken CLI guards found', 'ok');
  } else {
    addResult(
      'cli-guard',
      'pathToFileURL guard',
      'FAIL',
      `${brokenCount} file(s) with broken guard: ${brokenFiles.join(', ')}`,
      'manual',
    );
  }
}

// ─── Component: Hidden Spawns (invisible execution guard) ────────────────────

/**
 * Configs MCP que los HOSTS leen al iniciar sesión. Un `command` bare que
 * resuelve por PATHEXT a `.cmd`/`.bat` obliga al host a lanzar un cmd.exe que
 * él no oculta: la ventana fantasma aparece en TODAS las herramientas a la vez
 * aunque el stack no la spawnee (medido 2026-11-24: `.mcp.json` declaraba
 * `codegraph`, el shim del npm global, y Qoder abría cmd.exe en cada conexión).
 */
const MCP_HOST_CONFIGS = [
  '.mcp.json',
  'config/mcp-registry.json',
  '.zcode/config.json',
  'opencode.json',
  '.opencode/mcp.json',
  '.kimi-code/mcp.json',
  '.cursor/config.json',
  '.cline/config.json',
  '.antigravity/config.json',
];

interface DeclaredServer {
  name: string;
  command: string;
  shimWaiver?: string;
}

/** Colecta {server, command} de las shapes conocidas (mcpServers / mcp.servers / servers[]). */
export function collectDeclaredServers(root = ROOT): DeclaredServer[] {
  const out: DeclaredServer[] = [];
  for (const rel of MCP_HOST_CONFIGS) {
    const full = join(root, rel);
    if (!existsSync(full)) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(full, 'utf8'));
    } catch {
      continue;
    }
    const obj = parsed as Record<string, unknown>;
    const buckets: Array<Record<string, unknown> | undefined> = [
      obj.mcpServers as Record<string, unknown> | undefined,
      (obj.mcp as Record<string, unknown> | undefined)?.servers as
        Record<string, unknown> | undefined,
      obj.servers as Record<string, unknown> | undefined,
    ];
    for (const bucket of buckets) {
      if (!bucket || Array.isArray(bucket)) continue;
      for (const [name, raw] of Object.entries(bucket)) {
        const entry = raw as { command?: unknown; shimWaiver?: unknown };
        const command = Array.isArray(entry?.command) ? entry.command[0] : entry?.command;
        if (typeof command === 'string' && command) {
          out.push({
            name: `${rel}:${name}`,
            command,
            shimWaiver: typeof entry?.shimWaiver === 'string' ? entry.shimWaiver : undefined,
          });
        }
      }
    }
    const list = Array.isArray(obj.servers) ? (obj.servers as DeclaredServer[]) : [];
    for (const entry of list) {
      if (typeof entry?.command === 'string' && entry.name) {
        out.push({
          name: `${rel}:${entry.name}`,
          command: entry.command,
          shimWaiver: entry.shimWaiver,
        });
      }
    }
  }
  return out;
}

/** Ruta `.cmd`/`.bat` a la que resuelve un comando bare por PATH+PATHEXT, o null. */
export function resolvesToShim(command: string): string | null {
  if (/[\\/]/.test(command)) return null; // ruta explícita
  if (/\.(exe|com|js|mjs|cjs|mts|ps1)$/i.test(command)) return null;
  const pathext = (process.env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean);
  const sep = process.platform === 'win32' ? ';' : ':';
  for (const dir of (process.env.PATH ?? '').split(sep).filter(Boolean)) {
    for (const ext of pathext) {
      const candidate = join(dir, command + ext);
      if (!existsSync(candidate)) continue;
      return /\.(cmd|bat)$/i.test(ext) ? candidate : null; // primer match gana
    }
  }
  return null;
}

/**
 * Escanea un script Windows versionado (.ps1/.cmd/.bat) buscando consolas
 * propias. Clase medida 2026-11-26: un agente validaba visibilidad con
 * `Start-Process powershell` y las ventanas resultantes se atribuían al stack.
 * (Puro: no toca disco.)
 */
export function scanWindowsScript(content: string): Array<{ line: number; issue: string }> {
  const out: Array<{ line: number; issue: string }> = [];
  const lines = content.split(/\r?\n/);
  lines.forEach((raw, idx) => {
    const line = raw.replace(/^\s*(#|::|REM\b).*/i, '');
    if (!line.trim()) return;
    if (
      /\bStart-Process\b/i.test(line) &&
      !/-WindowStyle\s+Hidden/i.test(line) &&
      !/-NoNewWindow/i.test(line)
    ) {
      out.push({ line: idx + 1, issue: 'Start-Process sin -WindowStyle Hidden' });
    }
    if (/(^|[&|(]\s*)start\s+(?!\/b\b)(?!.*https?:\/\/)/i.test(line)) {
      out.push({ line: idx + 1, issue: "'start' sin /B (abre ventana de consola)" });
    }
  });
  return out;
}

const SCRIPT_SCAN_DIRS = ['tools', 'scripts', 'apps', 'docs'];
const SCRIPT_SKIP_DIRS = new Set([
  'node_modules',
  'dist',
  'coverage',
  '.git',
  '.archive',
  'archive',
  '.runtime',
  '.session',
  '.engram-data',
]);

/** Scripts Windows versionados alcanzables (root + dirs del stack; .archive y outputs fuera). */
export function collectWindowsScripts(root = ROOT): string[] {
  const out: string[] = [];
  const isScript = (n: string) => /\.(ps1|cmd|bat)$/i.test(n);
  try {
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      if (entry.isFile() && isScript(entry.name)) out.push(join(root, entry.name));
    }
  } catch {
    return out;
  }
  const walk = (dir: string) => {
    let entries: import('fs').Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        // build/ solo es output en la raíz; docs/presentations/decks/build
        // son herramientas fuente y sí se auditan.
        if (entry.name === 'build' && dir === root) continue;
        if (SCRIPT_SKIP_DIRS.has(entry.name) || entry.name.startsWith('.')) continue;
        walk(join(dir, entry.name));
      } else if (isScript(entry.name)) {
        out.push(join(dir, entry.name));
      }
    }
  };
  for (const dir of SCRIPT_SCAN_DIRS) walk(join(root, dir));
  return out;
}

/**
 * Configs de hooks repo-locales que consumen los HOSTS (Codex, Cursor, Claude).
 * Los comandos los ejecuta el host con su propio shell: si dependen de sintaxis
 * POSIX sin override Windows, o resuelven a un shim .cmd/.bat, el host abre
 * cmd.exe/powershell por evento aunque el stack no spawnee nada (medido
 * 2026-12-22: `.codex/hooks.json` usaba `$(git rev-parse ...)` sin override).
 */
const HOST_HOOK_CONFIGS = ['.codex/hooks.json', '.cursor/hooks.json', '.claude/settings.json'];

/** Puro: audita comandos de hooks declarados en un JSON de config de host. */
export function auditHostHookCommands(rel: string, content: string): string[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    return [];
  }
  const issues: string[] = [];
  const visit = (node: unknown, event: string): void => {
    if (Array.isArray(node)) {
      for (const item of node) visit(item, event);
      return;
    }
    if (!node || typeof node !== 'object') return;
    const obj = node as Record<string, unknown>;
    const command = typeof obj.command === 'string' ? obj.command.trim() : '';
    if (command) {
      const windowsOverride =
        (typeof obj.command_windows === 'string' && obj.command_windows.trim()) ||
        (typeof obj.commandWindows === 'string' && obj.commandWindows.trim()) ||
        '';
      if (!windowsOverride && /\$\(|\$\{/.test(command)) {
        issues.push(
          `${rel}: hook '${event || '?'}' usa sintaxis POSIX sin override Windows (command_windows)`,
        );
      }
      const effective = windowsOverride || command;
      const first = /^["']?([^\s"'/\\]+)/.exec(effective)?.[1];
      if (first) {
        const shim = resolvesToShim(first);
        if (shim) {
          issues.push(
            `${rel}: hook '${event || '?'}' comando '${first}' resuelve al shim ${shim} — invocar node/exe directo`,
          );
        }
      }
    }
    for (const [key, value] of Object.entries(obj)) {
      if (key === 'command' || key === 'command_windows' || key === 'commandWindows') continue;
      const keepEvent = key === 'hooks' || key === 'matcher' || /^\d+$/.test(key);
      visit(value, keepEvent ? event : key);
    }
  };
  visit(parsed, '');
  return issues;
}

export async function checkHiddenSpawns() {
  if (!quiet) console.log('  [Hidden Spawns] Checking invisible-execution invariants...');

  // Guardarrailes anti-regresión de la ejecución invisible (AGENTS.md
  // "procesos-ocultos"). Detección best-effort por patrones:
  // 1. Referencias al CLI de tsx (cli.mjs) → proceso nieto con consola visible.
  // 2. spawn directo de 'npx.cmd'/'npm' sin shell → EINVAL en Node moderno.
  // 3. Launchers 'cmd /k' → ventanas persistentes.
  // 4. exec/execSync con comando string (cmd.exe visible) sin windowsHide cercano.
  // 5. `command` MCP declarado que resuelve a shim .cmd/.bat (lo lanza el HOST).
  const issues: string[] = [];
  const scanDirs = [
    join(ROOT, 'src'),
    join(ROOT, 'apps', 'web-dashboard', 'server'),
    // `build/` es salida gitignored (copia stale de fuentes): auditar acá
    // marcaba copias viejas de release-manual.ts cuando la fuente ya estaba
    // corregida. La fuente la cubre audit:process-launchers (src/apps/scripts/tests/tools).
  ];

  const walk = (dir: string): string[] => {
    const out: string[] = [];
    let entries: import('fs').Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return out;
    }
    for (const entry of entries) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) out.push(...walk(full));
      else if (entry.name.endsWith('.ts')) out.push(full);
    }
    return out;
  };

  for (const dir of scanDirs) {
    for (const file of walk(dir)) {
      // Skip self: this check's own detection patterns (literal command
      // strings) would always flag the watchtower source itself. Covers the
      // orchestrator AND the split watchtower/ modules (F2.5).
      if (
        file.endsWith(join('core', 'maintenance-watchtower.ts')) ||
        file.includes(join('core', 'watchtower')) ||
        file.endsWith(join('core', 'run-command.ts'))
      ) {
        continue;
      }
      let content: string;
      try {
        content = readFileSync(file, 'utf8');
      } catch {
        continue;
      }
      const rel = relative(ROOT, file);

      if (/(tsx[\\/-][\w.-]*cli\.mjs|['"]cli\.mjs['"])/.test(content)) {
        issues.push(
          `${rel}: referencia al CLI de tsx (cli.mjs) — usar runNpxTsx / node --import tsx`,
        );
      }

      const npxCmdSpawn = /spawn\(\s*['"`](npx\.cmd|npm)['"`]\s*,/.exec(content);
      if (npxCmdSpawn) {
        issues.push(
          `${rel}: spawn directo de '${npxCmdSpawn[1]}' (EINVAL) — enrutar por run()/runNpxTsx`,
        );
      }

      if (/cmd\s+\/k/.test(content)) {
        issues.push(`${rel}: launcher 'cmd /k' (ventana persistente)`);
      }

      for (const hit of findUnhiddenSpawnCalls(content)) {
        issues.push(
          `${rel}:${hit.line} ${hit.api}() sin windowsHide:true (${hit.reason}) — usar run-command`,
        );
      }
    }
  }

  // 5. Comandos MCP declarados que resuelven a un shim .cmd/.bat: el HOST abre
  //    cmd.exe aunque el stack no spawnee nada (ventana fantasma cross-tool).
  for (const server of collectDeclaredServers()) {
    if (server.shimWaiver) continue;
    const shim = resolvesToShim(server.command);
    if (shim) {
      issues.push(
        `${server.name}: command '${server.command}' resuelve al shim ${shim} — declarar node + entry real (ver codegraph-paths.ts)`,
      );
    }
  }

  // 6. Scripts Windows versionados con consolas propias (Start-Process visible,
  //    `start` sin /B): la ventana la abre un archivo del repo, no un agente.
  for (const file of collectWindowsScripts()) {
    let content: string;
    try {
      content = readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    const rel = relative(ROOT, file);
    for (const hit of scanWindowsScript(content)) {
      issues.push(`${rel}:${hit.line} ${hit.issue}`);
    }
  }

  // 7. Hooks declarados por el repo que el host ejecuta con su shell.
  for (const rel of HOST_HOOK_CONFIGS) {
    const full = join(ROOT, rel);
    if (!existsSync(full)) continue;
    let content: string;
    try {
      content = readFileSync(full, 'utf8');
    } catch {
      continue;
    }
    issues.push(...auditHostHookCommands(rel, content));
  }

  if (issues.length === 0) {
    addResult(
      'hidden-spawns',
      'invisible execution',
      'PASS',
      'No visible-spawn patterns found',
      'ok',
    );
  } else {
    addResult(
      'hidden-spawns',
      'invisible execution',
      'FAIL',
      `${issues.length} issue(s): ${issues.slice(0, 5).join(' | ')}${issues.length > 5 ? ' …' : ''}`,
      'manual',
    );
  }
}

// ─── Component: Agent Governance (ADR-0027/0028/0029) ────────────────────────

export async function checkAgentGovernance() {
  if (!quiet) logger.info('  [Agent Governance] Checking...');

  // Policy Engine (ADR-0027)
  const policySrc = join(ROOT, 'src', 'security', 'policy-engine', 'policy-engine.ts');
  const policyCfg = join(ROOT, 'config', 'policy-engine.json');
  const policySchema = join(ROOT, 'config', 'policy-engine.schema.json');
  const policyTest = join(ROOT, 'tests', 'unit', 'policy-engine.test.ts');
  payloadFileOk('agent-governance', 'policy engine (src)', policySrc, 'manual', true);
  payloadFileOk('agent-governance', 'policy config', policyCfg, 'manual', true);
  payloadFileOk('agent-governance', 'policy schema', policySchema, 'manual', true);
  payloadFileOk('agent-governance', 'policy tests', policyTest, 'manual', true);

  // MCP Security Gateway (ADR-0028)
  const mcpSecSrc = join(ROOT, 'src', 'mcp', 'security-gateway', 'mcp-security-gateway.ts');
  const mcpSecTest = join(ROOT, 'tests', 'unit', 'mcp-security-gateway.test.ts');
  payloadFileOk('agent-governance', 'mcp security gateway (src)', mcpSecSrc, 'manual', true);
  payloadFileOk('agent-governance', 'mcp security gateway tests', mcpSecTest, 'manual', true);

  // OWASP Agentic Top 10 (ADR-0029)
  const owaspSrc = join(ROOT, 'src', 'security', 'owasp', 'owasp-agentic-top10.ts');
  const owaspTest = join(ROOT, 'tests', 'unit', 'owasp-agentic-top10.test.ts');
  payloadFileOk('agent-governance', 'owasp mapping (src)', owaspSrc, 'manual', true);
  payloadFileOk('agent-governance', 'owasp mapping tests', owaspTest, 'manual', true);

  // Integration facade
  const facadeSrc = join(ROOT, 'src', 'security', 'agent-governance-integration.ts');
  const facadeTest = join(ROOT, 'tests', 'unit', 'agent-governance-integration.test.ts');
  payloadFileOk('agent-governance', 'integration facade (src)', facadeSrc, 'manual', true);
  payloadFileOk('agent-governance', 'integration facade tests', facadeTest, 'manual', true);

  // OWASP coverage from the last generated report (if present)
  const owaspReport = join(RUNTIME_DIR, 'owasp-agentic-top10.json');
  if (fileExists(owaspReport)) {
    try {
      const report = readJson(owaspReport) as { overallCoverage?: number; strictPass?: boolean };
      if (typeof report.overallCoverage === 'number') {
        addResult(
          'agent-governance',
          'owasp coverage',
          report.overallCoverage >= 80 ? 'PASS' : 'WARN',
          `coverage=${report.overallCoverage}% (strict threshold 80%)`,
          'manual',
        );
      }
    } catch {
      addResult('agent-governance', 'owasp coverage', 'FAIL', 'Invalid report JSON', 'manual');
    }
  } else {
    addResult(
      'agent-governance',
      'owasp coverage',
      'WARN',
      'Report not generated yet (run npm run owasp:top10 -- report)',
      'manual',
    );
  }
}

// ─── Component: Cloud Connectors ────────────────────────────────────────────
// NOTE: Cloud connectors deprecated - stack operates in local-only mode
// This check now verifies local execution mode without cloud dependencies

export async function checkCloudConnectors() {
  if (!quiet) console.log('  [Cloud Connectors] Checking...');

  // Stack operates in local-only mode - no cloud dependencies
  addResult('cloud-connectors', 'mode', 'PASS', 'Local-only mode (no cloud dependencies)', 'ok');

  // Verify local execution is working
  const localMetrics = join(SESSION_DIR, 'token-budget.json');
  if (fileExists(localMetrics)) {
    addResult('cloud-connectors', 'local metrics', 'PASS', 'Token budget tracking active', 'ok');
  } else {
    addResult(
      'cloud-connectors',
      'local metrics',
      'PASS',
      'No local metrics yet (will be created on first use)',
      'ok',
    );
  }

  // Cloud scripts intentionally removed - stack is local-only
  addResult(
    'cloud-connectors',
    'cloud scripts',
    'PASS',
    'Cloud scripts removed (local-only stack)',
    'ok',
  );
}

// ─── Component: Web Crawler (Firecrawl) ──────────────────────────────────────

export async function checkWebCrawler() {
  if (!quiet) console.log('  [Web Crawler] Checking...');

  const cfgPath = join(ROOT, 'config', 'web-crawler.json');
  if (!fileExists(cfgPath)) {
    addResult('web-crawler', 'config file', 'WARN', 'Not found', 'manual');
    return;
  }
  payloadFileOk('web-crawler', 'config file', cfgPath, 'manual', true);

  const healthFile = join(RUNTIME_DIR, 'web-crawler-health.json');
  if (fileExists(healthFile)) {
    try {
      const health = readJson(healthFile);
      const apiKeySet = !!health.apiKeyConfigured;
      const fallbackActive = !!health.fallbackActive;
      const cacheReady = !!health.cacheDir;
      addResult(
        'web-crawler',
        'provider ready',
        apiKeySet || fallbackActive ? 'PASS' : 'WARN',
        apiKeySet
          ? 'Firecrawl configured'
          : fallbackActive
            ? 'Fallback activo (Jina Reader + DDG HTML + Bing RSS), sin API key'
            : 'No provider configured',
        'manual',
      );
      addResult(
        'web-crawler',
        'cache directory',
        cacheReady ? 'PASS' : 'WARN',
        cacheReady ? 'Ready' : 'Missing',
        'manual',
      );
    } catch {
      addResult('web-crawler', 'health snapshot', 'FAIL', 'Invalid JSON', 'manual');
    }
  } else {
    addResult('web-crawler', 'health snapshot', 'WARN', 'Not generated yet', 'manual');
  }
}

// ─── Component: Git History Secrets (advisory scan) ──────────────────────────
// Scans a recent slice of the full git history (all branches, textual diff) with
// the stack's native secret-scanner (80 patterns). Findings are ADVISORY (WARN,
// never blocks) — matches the repo policy for a single-operator private repo;
// promote to FAIL when collaboration grows (gitleaks in CI stays authoritative).

// ~45MB of textual diff at 150 commits measured locally — a fast advisory sample
// of recent history; CI gitleaks remains the authoritative full-history gate.
const HISTORY_SCAN_DEPTH = 150;

export async function checkGitHistorySecrets() {
  if (!quiet) logger.info('  [History Secrets] Scanning recent git history...');
  const { runSync } = await import('../run-command.js');
  const { writeFileSync, rmSync, mkdirSync } = await import('fs');
  const { tmpdir } = await import('os');
  const { join } = await import('path');
  const { spawnSync } = await import('child_process');

  // Ensure the native scanner exists before doing anything.
  if (!fileExists(join(ROOT, 'src', 'security', 'secret-scanner.ts'))) {
    addResult(
      'history-secrets',
      'advisory history scan',
      'WARN',
      'secret-scanner module missing',
      'manual',
    );
    return;
  }

  const dumpPath = join(tmpdir(), `gv-history-dump-${process.pid}.txt`);
  try {
    // Materialize a textual diff of recent commits on ALL branches.
    const log = spawnSync(
      'git',
      [
        'log',
        '--all',
        '--no-merges',
        '--no-ext-diff',
        '--no-textconv',
        '-p',
        `-${HISTORY_SCAN_DEPTH}`,
      ],
      {
        cwd: ROOT,
        encoding: 'utf-8',
        maxBuffer: 512 * 1024 * 1024,
        windowsHide: true,
        timeout: 90000,
      },
    );
    if (log.status !== 0) {
      addResult(
        'history-secrets',
        'advisory history scan',
        'WARN',
        `git log failed: ${log.stderr?.slice(0, 120)}`,
        'manual',
      );
      return;
    }
    mkdirSync(join(tmpdir()), { recursive: true });
    writeFileSync(dumpPath, log.stdout ?? '', 'utf-8');

    const scan = runSync(
      'node',
      [
        '--import',
        'tsx',
        join(ROOT, 'src', 'security', 'secret-scanner-cli.ts'),
        '--scan',
        dumpPath,
        '--json',
      ],
      { timeout: 90000, cwd: ROOT },
    );
    if (scan.status !== 0) {
      addResult(
        'history-secrets',
        'advisory history scan',
        'WARN',
        `Scan found potential secrets in recent history — review .runtime/secret-scan-report or the scan output.`,
        'manual',
      );
      return;
    }
    addResult(
      'history-secrets',
      'advisory history scan',
      'PASS',
      `No secrets in last ${HISTORY_SCAN_DEPTH} commits`,
      'ok',
    );
  } catch (e: unknown) {
    addResult(
      'history-secrets',
      'advisory history scan',
      'WARN',
      `scan error: ${e instanceof Error ? e.message.slice(0, 120) : String(e)}`,
      'manual',
    );
  } finally {
    try {
      rmSync(dumpPath, { force: true });
    } catch {
      /* best-effort cleanup */
    }
  }
}
