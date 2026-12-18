import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { normalizeFallbackState } from '../../src/ml/model-fallback-orchestrator.js';
import { evaluateCodeGraphAvailability } from '../../src/core/watchtower/checks-infra.js';
import {
  getOpenCodeMcpServerConfig,
  hasOpenCodeStdioMcpServer,
} from '../../src/core/watchtower/helpers.js';
import {
  evaluateProviderAlertStatus,
  evaluateProviderEvidenceStatus,
  evaluateTrackedModelHealth,
  extractManagedModelIds,
  getWatchtowerComponentStatus,
  readLatestSuccessfulProviderUsage,
  resolveActiveModelStatus,
} from '../../src/core/watchtower/checks-data.js';
import { getEmbeddingFreshnessHours } from '../../src/skills/skill-embedder-incremental.js';
import { findDuplicateJsonKeys } from '../../src/tools/json-lint.js';
import {
  extractLogTimestamp,
  findLatestModelErrorLine,
  isNewHealthEvent,
} from '../../src/ml/model-provider-healer.js';
import { getDetectedTool } from '../../src/core/detect-tool.js';
import { buildZCodeHookConfig, copySkillTree } from '../../src/integrations/zcode-sync.js';
import {
  evaluateRegression,
  percentile as performancePercentile,
  type PerformanceBaseline,
} from '../../src/monitor/performance-baseline.js';
import { summarizeDurations } from '../../src/monitor/performance-exercise.js';
import { discoverSkills, parseSkillDocument } from '../../src/skills/skill-embedder.js';
import { lexicalBoost } from '../../src/skills/skill-router.js';
import { parseExplicitOutcome } from '../../src/skills/skill-usage-tracker.js';
import { canAutoArchive } from '../../src/skills/skill-evolution-engine.js';
import { parseSkillRegistry } from '../../src/skills/skill-registry-parser.js';
import { readSkillOutcomeEvidence } from '../../src/skills/skill-quality-audit.js';
import { evaluateLiveProbe } from '../../src/skills/skill-e2e-runner.js';
import {
  getEngramInstallModule,
  isEngramDoctorHealthy,
} from '../../src/knowledge/engram-auto-update.js';
import {
  auditTools,
  compareSkillTrees,
  evaluateToolAudit,
  hasMiniMaxEngramMcpRuntime,
  hasAgentCoverage,
  nativeSkillSurfaceReady,
  zcodeEngramMode,
} from '../../src/integrations/tool-interoperability-audit.js';
import { findBrokenRelativeImports } from '../../src/tools/ast-import-parser.js';
import { discoverAuditRoots } from '../../src/infrastructure/npm-audit-pre-push.js';
import { checkDashboardHealth } from '../../src/ops/dashboard-health-checker.js';

function listenOnEphemeralPort(server: Server): Promise<number> {
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      assert.ok(address !== null && typeof address === 'object');
      resolve(address.port);
    });
  });
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
  });
}

test('normalizes legacy fallback state without losing counters', () => {
  const state = normalizeFallbackState({
    agentStates: {},
    globalFallbackCount: 7,
    lastUpdated: '2026-08-02T05:47:07.522Z',
  });

  assert.equal(state.activeModel, 'opencode-zen-C/big-pickle');
  assert.deepEqual(state.exhaustedModels, []);
  assert.deepEqual(state.agentModelOverrides, {});
  assert.equal(state.globalFallbackCount, 7);
});

test('interoperability requires the IDE native MCP configuration', () => {
  assert.equal(zcodeEngramMode(true), 'mcp');
  assert.equal(zcodeEngramMode(false), 'missing');
  assert.equal(hasAgentCoverage(21, 10), true);
  assert.equal(hasAgentCoverage(9, 10), false);
});

test('dependency audit discovers standalone app lockfiles', () => {
  const root = mkdtempSync(join(tmpdir(), 'gv-audit-roots-'));
  mkdirSync(join(root, 'apps', 'standalone'), { recursive: true });
  writeFileSync(join(root, 'package.json'), '{}');
  writeFileSync(join(root, 'apps', 'standalone', 'package.json'), '{}');
  writeFileSync(join(root, 'apps', 'standalone', 'pnpm-lock.yaml'), 'lockfileVersion: 9.0\n');

  assert.deepEqual(discoverAuditRoots(root), [root, join(root, 'apps', 'standalone')]);
});

test('accepts a configured stdio CodeGraph server without a persistent daemon', () => {
  assert.deepEqual(
    evaluateCodeGraphAvailability({
      indexOk: true,
      mcpConfigured: true,
      pidAlive: false,
      processRunning: false,
    }),
    {
      status: 'PASS',
      detail: 'MCP stdio configured; starts on demand',
      action: 'ok',
    },
  );
});

test('reads only enabled MCP servers from OpenCode mcp.servers', () => {
  const config = {
    mcp: {
      servers: {
        codegraph: { command: ['node'], enabled: true },
        'gv-analytics-atlassian': { command: ['node'], enabled: true },
        disabled: { command: ['node'], enabled: false },
      },
      legacy: { command: ['node'] },
    },
  };

  assert.deepEqual(getOpenCodeMcpServerConfig(config, 'codegraph'), {
    command: ['node'],
    enabled: true,
  });
  assert.equal(hasOpenCodeStdioMcpServer(config, 'codegraph'), true);
  assert.equal(getOpenCodeMcpServerConfig(config, 'disabled'), undefined);
  assert.equal(hasOpenCodeStdioMcpServer(config, 'disabled'), false);
  assert.equal(getOpenCodeMcpServerConfig(config, 'legacy'), undefined);
  assert.equal(
    hasOpenCodeStdioMcpServer({ mcp: { servers: { codegraph: {} } } }, 'codegraph'),
    false,
  );
});

test('alerts only when the unhealthy provider is the active model', () => {
  assert.equal(evaluateProviderAlertStatus('glm-5.3-flash', 'big-pickle'), 'PASS');
  assert.equal(evaluateProviderAlertStatus('glm-5.3-flash', 'glm-5.3-flash'), 'WARN');
});

test('does not equate an expired provider-error cooldown with a verified recovery', () => {
  assert.equal(
    evaluateProviderEvidenceStatus('glm-4-7', 'big-pickle', {
      status: 'healthy',
      lastDetectedAt: '2026-10-06T18:46:49.846Z',
    }),
    'WARN',
  );
  assert.equal(
    evaluateProviderEvidenceStatus('big-pickle', 'big-pickle', { status: 'unknown' }),
    'WARN',
  );
  assert.equal(
    evaluateProviderEvidenceStatus('mimo', 'big-pickle', {
      status: 'healthy',
      lastSuccessAt: new Date().toISOString(),
    }),
    'PASS',
  );
});

test('provider health alerts only for models inside the active routing scope', () => {
  const managed = extractManagedModelIds(
    {
      defaults: { model: 'opencode-zen-C/big-pickle' },
      fallback: { model: 'opencode-zen-C/mimo-v2.6-flash-free' },
      failover: { fallbackModel: 'opencode-zen-C/glm-5.3-flash-free' },
      agentBindings: { ORCHESTRATOR: { model: 'opencode-zen-C/nemotron-3.5-lightning-free' } },
    },
    {
      agentFallbacks: {
        DEV: { primary: 'opencode-zen-C/big-pickle', chain: ['ollama/qwen2.5-coder:7b'] },
      },
      universalFallbacks: ['ollama/qwen2.5-coder:14b'],
    },
  );
  assert.deepEqual(managed.sort(), [
    'ollama/qwen2.5-coder:14b',
    'ollama/qwen2.5-coder:7b',
    'opencode-zen-C/big-pickle',
    'opencode-zen-C/glm-5.3-flash-free',
    'opencode-zen-C/mimo-v2.6-flash-free',
    'opencode-zen-C/nemotron-3.5-lightning-free',
  ]);

  const staleEvidence = {
    status: 'unhealthy',
    reason: 'prior provider error',
    lastDetectedAt: '2026-08-06T22:07:32.832Z',
    cooldownUntil: '2026-08-06T23:07:32.834Z',
  };
  const activeModel = 'opencode-zen-C/big-pickle';

  // Legacy residue outside routing: untracked PASS, never a permanent WARN.
  const untracked = evaluateTrackedModelHealth(
    'kimi-2-5',
    'littellmott-nuevo',
    activeModel,
    staleEvidence,
    managed,
  );
  assert.equal(untracked.status, 'PASS');
  assert.equal(untracked.detail, 'untracked (not in active routing)');

  // A routed model without a fresh success keeps the honest WARN (quota case),
  // including a state entry recorded under a stale provider alias.
  assert.equal(
    evaluateTrackedModelHealth('big-pickle', 'opencode', activeModel, staleEvidence, managed)
      .status,
    'WARN',
  );
  assert.equal(
    evaluateTrackedModelHealth('big-pickle', 'opencode-zen-C', activeModel, staleEvidence, managed)
      .status,
    'WARN',
  );

  // The active model is never downscoped, even if it were missing from routing.
  assert.equal(
    evaluateTrackedModelHealth('big-pickle', 'opencode', activeModel, staleEvidence, []).status,
    'WARN',
  );

  // Unreadable router configs fail open (empty managed set keeps legacy WARN).
  assert.equal(
    evaluateTrackedModelHealth('kimi-2-5', 'littellmott-nuevo', activeModel, staleEvidence, [])
      .status,
    'WARN',
  );

  // A routed model with a fresh verified success still passes.
  assert.equal(
    evaluateTrackedModelHealth(
      'mimo-v2.6-flash-free',
      'opencode',
      activeModel,
      { status: 'healthy', lastSuccessAt: new Date().toISOString() },
      managed,
    ).status,
    'PASS',
  );
});

test('uses successful Nexus token completions as provider recovery evidence', () => {
  const db = new Database(':memory:');
  db.exec('CREATE TABLE token_usage (model TEXT, timestamp TEXT, completion_tokens INTEGER);');
  db.prepare('INSERT INTO token_usage VALUES (?, ?, ?)').run(
    'big-pickle',
    '2026-10-24 21:06:54',
    3,
  );
  db.prepare('INSERT INTO token_usage VALUES (?, ?, ?)').run(
    'mimo-v2.6-flash-free',
    '2026-10-24 21:06:53',
    0,
  );
  try {
    assert.equal(
      readLatestSuccessfulProviderUsage(db, 'opencode-zen-C/big-pickle'),
      '2026-10-24 21:06:54',
    );
    assert.equal(readLatestSuccessfulProviderUsage(db, 'mimo-v2.6-flash-free'), undefined);
  } finally {
    db.close();
  }
});

test('component rollup preserves WARN instead of displaying OK when checks warn', () => {
  assert.equal(getWatchtowerComponentStatus({ fails: 0, warns: 2 }), 'WARN');
  assert.equal(getWatchtowerComponentStatus({ fails: 1, warns: 0 }), 'ISSUES');
  assert.equal(getWatchtowerComponentStatus({ fails: 0, warns: 0 }), 'OK');
});

test('uses the latest successful embedding verification as freshness source', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gv-embeddings-'));
  const indexPath = join(dir, 'skill-embeddings.json');
  const metaPath = join(dir, 'skill-meta.json');
  const now = Date.parse('2026-09-17T18:00:00.000Z');

  writeFileSync(indexPath, JSON.stringify({ generated: '2026-09-10T00:00:00.000Z' }));
  writeFileSync(metaPath, JSON.stringify({ lastBuilt: '2026-09-17T17:30:00.000Z' }));

  assert.equal(getEmbeddingFreshnessHours(indexPath, metaPath, now), 0.5);
});

test('reports duplicate JSON keys with their object path', () => {
  assert.deepEqual(findDuplicateJsonKeys('{"scripts":{"check":"first","check":"second"}}'), [
    'scripts.check',
  ]);
});

test('keeps provider health event time and rejects an already processed log line', () => {
  const line = 'timestamp=2026-09-15T22:14:28.287Z level=ERROR modelID=glm-5.3-flash error="bad"';
  const eventAt = extractLogTimestamp(line, Date.parse('2026-09-17T18:00:00.000Z'));

  assert.equal(eventAt, '2026-09-15T22:14:28.287Z');
  assert.equal(isNewHealthEvent(eventAt, '2026-09-17T17:57:22.602Z'), false);
  assert.equal(isNewHealthEvent('2026-09-17T18:01:00.000Z', eventAt), true);
});

test('selects the latest provider error line that still identifies a model', () => {
  const lines = [
    'timestamp=2026-09-15T22:14:28.287Z level=ERROR modelID=glm-5.3-flash error="unknown field provider"',
    'timestamp=2026-09-15T22:14:28.290Z level=ERROR message=process error="unknown field provider"',
  ];

  assert.equal(findLatestModelErrorLine(lines, /unknown field provider/i), lines[0]);
});

test('explicit Codex runtime wins over the repository OpenCode marker', () => {
  const previous = process.env.CODEX_SESSION_ID;
  process.env.CODEX_SESSION_ID = 'contract-test';
  try {
    const detected = getDetectedTool();
    assert.equal(detected.name, 'codex');
    assert.equal(detected.isCodex, true);
    assert.equal(detected.confidence, 100);
  } finally {
    if (previous === undefined) delete process.env.CODEX_SESSION_ID;
    else process.env.CODEX_SESSION_ID = previous;
  }
});

test('ZCode hook synchronization preserves plugins and avoids the tsx CLI process', () => {
  const config = buildZCodeHookConfig(
    { plugins: { enabledPlugins: { 'github@zcode-plugins-official': true } } },
    'C:\\Workspace_local\\gentle-vanguard',
  );
  const serialized = JSON.stringify(config);

  assert.match(serialized, /github@zcode-plugins-official/);
  assert.match(serialized, /--import/);
  assert.doesNotMatch(serialized, /cli\.mjs/);
});

test('cross-tool skill synchronization preserves nested resources', () => {
  const root = mkdtempSync(join(tmpdir(), 'gv-skill-copy-'));
  const source = join(root, 'source');
  const target = join(root, 'target');
  mkdirSync(join(source, 'references'), { recursive: true });
  writeFileSync(join(source, 'SKILL.md'), '---\nname: test\ndescription: test\n---\n');
  writeFileSync(join(source, 'references', 'contract.md'), 'nested evidence');

  copySkillTree(source, target);

  assert.equal(existsSync(join(target, 'SKILL.md')), true);
  assert.equal(readFileSync(join(target, 'references', 'contract.md'), 'utf8'), 'nested evidence');
});

test('cross-tool skill freshness detects changed and unexpected assets', () => {
  const root = mkdtempSync(join(tmpdir(), 'gv-skill-freshness-'));
  const source = join(root, 'source');
  const target = join(root, 'target');
  mkdirSync(join(source, 'references'), { recursive: true });
  mkdirSync(join(target, 'references'), { recursive: true });
  writeFileSync(join(source, 'SKILL.md'), 'canonical');
  writeFileSync(join(source, 'references', 'contract.md'), 'v1');
  writeFileSync(join(target, 'SKILL.md'), 'canonical');
  writeFileSync(join(target, 'references', 'contract.md'), 'v1');

  assert.deepEqual(compareSkillTrees(source, target), { fresh: true, differences: [] });

  writeFileSync(join(target, 'references', 'contract.md'), 'stale');
  assert.equal(compareSkillTrees(source, target).fresh, false);

  writeFileSync(join(target, 'references', 'contract.md'), 'v1');
  writeFileSync(join(target, 'unexpected.txt'), 'obsolete');
  const unexpected = compareSkillTrees(source, target);
  assert.equal(unexpected.fresh, false);
  assert.match(unexpected.differences.join('\n'), /unexpected\.txt/);
});

test('OpenCode native skill surface requires complete, fresh canonical skills', () => {
  assert.equal(nativeSkillSurfaceReady(0, 27, false), false);
  assert.equal(nativeSkillSurfaceReady(27, 27, false), false);
  assert.equal(nativeSkillSurfaceReady(26, 27, true), false);
  assert.equal(nativeSkillSurfaceReady(27, 27, true), true);
});

test('dashboard health checker reports Vite availability separately from WS health', async () => {
  const ws = createServer((req, res) => {
    if (req.url === '/api/health/live' || req.url === '/api/metrics') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ status: 'ok' }));
      return;
    }
    res.writeHead(404).end();
  });
  const closedViteProbe = createServer();
  const wsPort = await listenOnEphemeralPort(ws);
  const closedVitePort = await listenOnEphemeralPort(closedViteProbe);
  await closeServer(closedViteProbe);

  try {
    const result = await checkDashboardHealth(wsPort, closedVitePort);
    assert.equal(result.status, 'healthy');
    assert.equal(result.httpHealthOk, true);
    assert.equal(result.viteOk, false);
    assert.match(result.message, /Vite not responding/);
  } finally {
    await closeServer(ws);
  }
});

test('MiniMax audit rejects stale inventory and checks the enabled local Engram configuration', () => {
  const home = mkdtempSync(join(tmpdir(), 'gv-minimax-profile-'));
  const dir = join(home, '.minimax');
  mkdirSync(dir);
  const config = join(dir, 'mcp.json');
  const command = join(home, 'engram.exe');
  writeFileSync(command, 'fixture');
  const server = {
    type: 'stdio',
    enabled: true,
    configured: true,
    command,
    args: ['mcp', '--tools=agent'],
  };
  const inspect = () => auditTools(home, home, home).find((row) => row.tool === 'MiniMax Code')!;
  const configure = (engram: unknown) =>
    writeFileSync(config, JSON.stringify({ mcpServers: { engram } }));
  writeFileSync(
    join(dir, 'mcp-runtime-names.json'),
    JSON.stringify({
      servers: [{ raw: 'engram', segment: 'engram', tools: [{ raw: 'mem_search' }] }],
    }),
  );
  assert.equal(inspect().engram, 'missing');
  assert.equal(inspect().status, 'WARN');
  assert.match(inspect().detail, /histórica/);
  for (const override of [
    { enabled: false },
    { enabled: 'false' },
    { configured: false },
    { configured: 'false' },
    { type: 'sse' },
    { command: join(dir, 'engram.exe') },
    { command: process.execPath },
    { args: ['version'] },
  ]) {
    configure({ ...server, ...override });
    assert.equal(inspect().engram, 'missing', JSON.stringify(override));
  }
  writeFileSync(config, '{');
  assert.equal(inspect().engram, 'missing');
  configure(server);
  assert.equal(inspect().engram, 'mcp');
  writeFileSync(join(dir, 'mcp-runtime-names.json'), '{}');
  assert.equal(inspect().engram, 'mcp');
});

test('MiniMax Engram MCP runtime detection requires an Engram server with mem tools', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gv-minimax-mcp-'));
  const runtime = join(dir, 'mcp-runtime-names.json');

  writeFileSync(
    runtime,
    JSON.stringify({
      servers: [
        {
          raw: 'configured/engram',
          segment: 'engram',
          tools: [{ raw: 'mem_search', segment: 'mem_search' }],
        },
      ],
    }),
  );
  assert.equal(hasMiniMaxEngramMcpRuntime(runtime), true);

  writeFileSync(
    runtime,
    JSON.stringify({
      servers: [
        { raw: 'not-engram', tools: [{ raw: 'mem_search' }] },
        { raw: 'engram', tools: [{ raw: 'other_mem_search' }] },
      ],
    }),
  );
  assert.equal(hasMiniMaxEngramMcpRuntime(runtime), false);

  writeFileSync(
    runtime,
    JSON.stringify({
      servers: [
        {
          raw: 'configured/codegraph',
          segment: 'codegraph',
          tools: [{ raw: 'graph_search', segment: 'graph_search' }],
        },
        {
          raw: 'configured/engram',
          segment: 'engram',
          tools: [{ raw: 'health', segment: 'health' }],
        },
      ],
    }),
  );
  assert.equal(hasMiniMaxEngramMcpRuntime(runtime), false);
  assert.equal(hasMiniMaxEngramMcpRuntime(join(dir, 'missing.json')), false);
});

test('close import validation ignores examples inside template literals', () => {
  const root = mkdtempSync(join(tmpdir(), 'gv-import-scan-'));
  const source = join(root, 'source.ts');
  writeFileSync(join(root, 'actual.ts'), 'export const value = true;\n');
  writeFileSync(
    source,
    "const lesson = `import { fake } from './missing-example.js';`;\n" +
      "import { value } from './actual.js';\n",
  );

  assert.deepEqual(findBrokenRelativeImports(source), []);

  writeFileSync(source, readFileSync(source, 'utf8') + "import { missing } from './missing.js';\n");
  const broken = findBrokenRelativeImports(source);
  assert.equal(broken.length, 1);
  assert.equal(broken[0].path, './missing.js');
  assert.equal(broken[0].line, 3);
});

test('close phases use canonical CodeGraph sync and treat neutral feedback as evaluated', () => {
  const source = readFileSync(join(process.cwd(), 'src/session/session-close/phases.ts'), 'utf8');

  assert.match(source, /runScript\('src\/integrations\/codegraph-sync-autostart\.ts'/);
  assert.doesNotMatch(source, /runScript\('src\/codegraph-sync-autostart\.ts'/);
  assert.match(source, /phase: 'outcome-feedback',\s+status: 'PASS'/);
});

test('dashboard launchers do not emit legacy root-level dashboard script paths', () => {
  for (const file of ['src/ops/dashboard-start.ts', 'src/ops/quick-start.ts']) {
    const source = readFileSync(join(process.cwd(), file), 'utf8');
    assert.doesNotMatch(source, /src\/dashboard-(start|stop|ws-autostart)\.ts/);
  }
});

test('Engram updater selects the major-version Go module and validates doctor v2', () => {
  assert.equal(
    getEngramInstallModule('1.20.0'),
    'github.com/Gentleman-Programming/engram/cmd/engram@v1.20.0',
  );
  assert.equal(
    getEngramInstallModule('2.0.0'),
    'github.com/Gentleman-Programming/engram/v2/cmd/engram@v2.0.0',
  );
  assert.equal(
    isEngramDoctorHealthy(
      JSON.stringify({
        status: 'ok',
        summary: { total: 9, ok: 9, warnings: 0, blocked: 0, errors: 0 },
      }),
      0,
    ),
    true,
  );
  assert.equal(
    isEngramDoctorHealthy(
      JSON.stringify({
        status: 'warning',
        summary: { total: 9, ok: 8, warnings: 1, blocked: 0, errors: 0 },
      }),
      0,
    ),
    false,
  );
  const source = readFileSync(
    join(import.meta.dirname, '..', '..', 'src', 'knowledge', 'engram-auto-update.ts'),
    'utf8',
  );
  assert.doesNotMatch(source, /^\s*process\.exit\(/m);
});

test('tool audit gate requires all expected clients to pass', () => {
  const base = {
    profile: true,
    hostConfig: true,
    agents: null,
    skills: 28,
    hooks: 'n/a' as const,
    engram: 'mcp' as const,
    instructions: true,
    assets: 'fresh' as const,
    hostType: 'desktop IDE',
    detail: 'ok',
  };
  const rows = [
    'OpenCode',
    'Codex',
    'ZCode',
    'MiniMax Code',
    'GitHub Copilot',
    'Antigravity',
    'Kimi',
    'Qoder',
  ].map((tool) => ({ ...base, tool, status: 'PASS' as const }));

  assert.deepEqual(evaluateToolAudit(rows), {
    passed: true,
    detail: '8/8 desktop IDE configuration surfaces PASS (not runtime task qualification)',
  });

  assert.deepEqual(evaluateToolAudit(rows.slice(0, 5)), {
    passed: false,
    detail: 'missing tool surfaces: Antigravity, Kimi, Qoder',
  });

  assert.deepEqual(
    evaluateToolAudit([
      { ...rows[0], status: 'WARN', detail: 'IDE configuration missing' },
      ...rows.slice(1),
    ]),
    {
      passed: false,
      detail: 'non-PASS tools: OpenCode=WARN (IDE configuration missing)',
    },
  );
});

test('Watchtower self-tests use the direct hidden TypeScript runner', () => {
  const source = readFileSync(
    join(import.meta.dirname, '..', '..', 'src', 'core', 'watchtower', 'checks-infra.ts'),
    'utf8',
  );

  assert.match(source, /runNpxTsxSync\('src\/core\/orchestrator-loop-guard\.ts'/);
  assert.match(source, /runNpxTsxSync\(\s*'src\/security\/guardrails\/input-moderation\.ts'/);
  assert.doesNotMatch(source, /runSync\('npx', \['tsx'/);
});

test('history secret scan avoids external diff converters', () => {
  const source = readFileSync(
    join(import.meta.dirname, '..', '..', 'src', 'core', 'watchtower', 'checks-security.ts'),
    'utf8',
  );

  assert.match(source, /'--no-ext-diff'/);
  assert.match(source, /'--no-textconv'/);
});

test('gv-analytics launcher and watchtower use Command Center pidfiles', () => {
  const launcher = readFileSync(
    join(import.meta.dirname, '..', '..', 'src', 'ops', 'gv-analytics-launcher.ts'),
    'utf8',
  );
  const watchtower = readFileSync(
    join(import.meta.dirname, '..', '..', 'src', 'core', 'watchtower', 'checks-dashboard.ts'),
    'utf8',
  );

  assert.match(launcher, /app-analytics-api\.pid/);
  assert.match(launcher, /app-analytics-vite\.pid/);
  assert.match(watchtower, /app-analytics-api\.pid/);
  assert.match(watchtower, /app-analytics-vite\.pid/);
});

test('upgrade package scripts route through the canonical gv CLI', () => {
  const pkg = JSON.parse(
    readFileSync(join(import.meta.dirname, '..', '..', 'package.json'), 'utf8'),
  ) as { scripts?: Record<string, string> };

  assert.equal(pkg.scripts?.upgrade, 'npx tsx src/cli/gv.ts upgrade');
  assert.equal(pkg.scripts?.['upgrade:check'], 'npx tsx src/cli/gv.ts upgrade --check');
});

test('academy validation delegates to the canonical multi-course validator', () => {
  const source = readFileSync(
    join(import.meta.dirname, '..', '..', 'src', 'ops', 'academy-auto-updater.ts'),
    'utf8',
  );
  assert.match(source, /validate-multi-course\.mjs/);
  assert.doesNotMatch(source, /const requiredTracks = \[/);
});

test('performance gate stays neutral without evidence and fails a measured regression', () => {
  assert.equal(performancePercentile([10, 20, 30, 40], 95), 40);
  const baseline = {
    latency: { samples: 50, avg: 100, p50: 80, p95: 100, p99: 120, byRoute: [] },
    tokens: {
      samples: 20,
      total: 2000,
      averagePerTransaction: 100,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      byAgent: [],
    },
    cache: {
      requests: 20,
      hits: 18,
      misses: 2,
      hitRate: 90,
      responseEntries: 1,
      responseEntryHits: 1,
      expiredEntries: 0,
    },
    quality: { minSamples: 20, latency: 'sufficient', tokens: 'sufficient', cache: 'sufficient' },
    generatedAt: '2026-09-17T00:00:00.000Z',
    source: 'nexus',
    windowDays: 30,
  } satisfies PerformanceBaseline;
  assert.equal(evaluateRegression(baseline, null).status, 'NEUTRAL');
  const current = structuredClone(baseline);
  current.latency.p95 = 125;
  assert.equal(evaluateRegression(current, baseline).status, 'FAIL');
  current.latency.samples = 26;
  assert.equal(evaluateRegression(current, baseline).status, 'PASS');
});

test('performance exercise summarizes measured durations without losing precision bounds', () => {
  assert.deepEqual(summarizeDurations([0.8146, 1.5, 6.2638]), {
    minMs: 0.815,
    avgMs: 2.859,
    maxMs: 6.264,
  });
});

test('discovers SKILL.md metadata and gives later canonical roots precedence', () => {
  const root = mkdtempSync(join(tmpdir(), 'gv-skill-discovery-'));
  const migrated = join(root, 'migrated', 'research');
  const canonical = join(root, 'canonical', 'research');
  mkdirSync(migrated, { recursive: true });
  mkdirSync(canonical, { recursive: true });
  writeFileSync(
    join(migrated, 'SKILL.md'),
    '---\nname: web-research\ndescription: Migrated description\ntriggers: [crawl]\n---\n',
  );
  writeFileSync(
    join(canonical, 'SKILL.md'),
    '---\nname: web-research\ndescription: Canonical web research capability\nmetadata:\n  trigger: search the web, documentation\n---\n',
  );

  const parsed = parseSkillDocument(readFileSync(join(canonical, 'SKILL.md'), 'utf8'), 'research');
  assert.deepEqual(parsed.triggers, ['search the web', 'documentation']);
  const skills = discoverSkills([join(root, 'migrated'), join(root, 'canonical')], {
    'web-research': 'KNOWLEDGE',
  });
  assert.equal(skills['web-research'].description, 'Canonical web research capability');
  assert.equal(skills['web-research'].agent, 'KNOWLEDGE');
  assert.deepEqual(skills['web-research'].triggers, ['crawl', 'search the web', 'documentation']);
});

test('hybrid skill routing favors explicit capability names and trigger phrases', () => {
  const query = ['research', 'official', 'web', 'sources', 'documentation'];
  assert.equal(lexicalBoost(query, 'web-research', ['search the web']), 0.2);
  assert.equal(lexicalBoost(query, 'documentation-skill', ['documentation']), 0.04);
  assert.equal(lexicalBoost(query, 'unrelated-skill', ['database backup']), 0);
});

test('skill outcomes are recorded only when execution result is explicit', () => {
  assert.equal(parseExplicitOutcome('completed'), true);
  assert.equal(parseExplicitOutcome('FAILED'), false);
  assert.equal(parseExplicitOutcome('used'), null);
  assert.equal(parseExplicitOutcome(null), null);
});

test('skill lifecycle evidence excludes evaluation and maintenance outcomes', () => {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE skill_execution_outcomes (
      tenant_id TEXT NOT NULL,
      skill_id TEXT NOT NULL,
      success INTEGER NOT NULL,
      duration_ms REAL,
      evidence_kind TEXT NOT NULL
    );
    INSERT INTO skill_execution_outcomes VALUES
      ('gentle-vanguard', 'nexus-database', 1, 10, 'production'),
      ('gentle-vanguard', 'nexus-database', 1, 20, 'evaluation'),
      ('gentle-vanguard', 'nexus-database', 1, 30, 'evaluation'),
      ('gentle-vanguard', 'nexus-database', 1, 40, 'maintenance');
  `);

  const evidence = readSkillOutcomeEvidence(db);
  assert.equal(evidence.production[0].outcomes, 1);
  assert.deepEqual(evidence.counts, { production: 1, evaluation: 2, maintenance: 1 });
  db.close();
});

test('live skill probes require both a zero exit and their evidence pattern', () => {
  assert.deepEqual(evaluateLiveProbe(0, '[db-health] HEALTHY', 'HEALTHY'), {
    passed: true,
    reason: 'exit=0 and evidence matched',
  });
  assert.deepEqual(evaluateLiveProbe(0, 'completed without marker', 'HEALTHY'), {
    passed: false,
    reason: 'expected evidence not found: HEALTHY',
  });
  assert.deepEqual(evaluateLiveProbe(1, 'HEALTHY', 'HEALTHY'), {
    passed: false,
    reason: 'command exited with status 1',
  });
});

test('skill auto-archive requires explicit enablement and no confirmation gate', () => {
  const base = {
    usageAnalysis: {
      minDataPoints: 2,
      staleDays: 30,
      deprecateDays: 60,
      archiveDays: 90,
      lowSuccessThreshold: 0.4,
      highSuccessThreshold: 0.85,
    },
    gapDetection: { enabled: true, minFrequency: 2, maxSuggestions: 8 },
    refinements: { enabled: true, maxSuggestions: 10, minImprovementPotential: 0.2 },
    deprecation: { enabled: true, autoDeprecate: false, requireConfirmation: true },
    outputDir: '.session/evolution',
  };
  assert.equal(canAutoArchive(base), false);
  assert.equal(
    canAutoArchive({
      ...base,
      deprecation: { enabled: true, autoDeprecate: true, requireConfirmation: false },
    }),
    true,
  );
});

test('skill registry parser reads the Skill column without creating header metrics', () => {
  const registry = `| Agent | Skill | Triggers |\n|---|---|---|\n| ops | nexus-database | db |\n| gov | code-review-and-quality | review |`;
  assert.deepEqual(parseSkillRegistry(registry), ['code-review-and-quality', 'nexus-database']);
});

// ─── Coherencia del veredicto del modelo activo (2026-11-06) ────────────────
// El watchtower reportaba a la vez "inference probe: PASS - respondio" y
// "active model: WARN - no fresh successful probe": dos veredictos OPUESTOS
// para la misma afirmacion, en la misma corrida.

test('la inferencia externa sin evidencia HTTP conserva fallos y evita falsos positivos', () => {
  assert.equal(
    resolveActiveModelStatus('codex/model', 'WARN', { verdict: 'UNKNOWN' }).status,
    'UNVERIFIED',
  );
  assert.equal(
    resolveActiveModelStatus('codex/model', 'FAIL', { verdict: 'UNKNOWN' }).status,
    'FAIL',
  );
  assert.equal(resolveActiveModelStatus('codex/model', 'WARN', { verdict: 'FAIL' }).status, 'FAIL');
});

test('la inferencia real PASS hace que el modelo activo sea PASS', () => {
  const r = resolveActiveModelStatus('ollama/qwen2.5-coder:14b', 'WARN', {
    verdict: 'PASS',
    entry: {
      status: 'OK',
      responded: true,
      quota: false,
      latencyMs: 251,
      checkedAt: new Date().toISOString(),
    },
  });
  assert.equal(r.status, 'PASS');
  assert.match(r.detail, /respondio en inferencia real \(251ms\)/);
});

test('la inferencia real FAIL hace que el modelo activo sea FAIL', () => {
  const r = resolveActiveModelStatus('opencode-zen-C/mimo-v2.6-flash-free', 'WARN', {
    verdict: 'FAIL',
    entry: {
      status: 'USAGE_LIMIT',
      responded: true,
      quota: true,
      checkedAt: new Date().toISOString(),
    },
  });
  assert.equal(r.status, 'FAIL');
  assert.match(r.detail, /respondio con error \(USAGE_LIMIT\)/);
});

test('CONTRATEST: sin veredicto de inferencia se respeta el respaldo', () => {
  const warn = resolveActiveModelStatus('x/y', 'WARN', { verdict: 'UNKNOWN' });
  assert.equal(warn.status, 'WARN');
  const pass = resolveActiveModelStatus('x/y', 'PASS', { verdict: 'UNKNOWN' });
  assert.equal(pass.status, 'PASS');
});
