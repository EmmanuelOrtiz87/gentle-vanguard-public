#!/usr/bin/env node
/** Audita disponibilidad real y contratos cross-tool sin leer credenciales. */
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { basename, isAbsolute, join, resolve } from 'node:path';
import { readJsonOrNull } from '../core/json-io.js';
import { homedir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { CRITICAL_SKILLS } from './skill-sync.js';
import { probeLocalClient } from './local-client-probe.js';
import { selectorReadbacks } from '../ml/model-session-state.js';
import { codexTokenSafetyProblems, parseTomlScalars } from '../tokens/token-safety.js';

type Status = 'PASS' | 'WARN' | 'FAIL';

export interface ToolAudit {
  tool: string;
  status: Status;
  profile: boolean;
  hostConfig: boolean;
  agents: number | null;
  skills: number;
  hooks: 'safe' | 'unsafe' | 'n/a';
  engram: 'mcp' | 'missing' | 'unverified';
  instructions: boolean;
  assets: 'fresh' | 'stale' | 'n/a';
  hostType: string;
  detail: string;
}

interface SkillTreeComparison {
  fresh: boolean;
  differences: string[];
}

const EXPECTED_TOOL_SURFACES = [
  'OpenCode',
  'Codex',
  'MiniMax Code',
  'GitHub Copilot',
  'Antigravity',
];

function listRelativeFiles(root: string, current = root): string[] {
  if (!existsSync(current)) return [];
  const files: string[] = [];
  for (const entry of readdirSync(current, { withFileTypes: true })) {
    const path = join(current, entry.name);
    if (entry.isDirectory()) files.push(...listRelativeFiles(root, path));
    else if (entry.isFile()) files.push(path.slice(root.length + 1).replace(/\\/g, '/'));
  }
  return files.sort();
}

/** null = archivo ilegible (p. ej. race con tool-interoperability-sync que lo
 *  reescribe en paralelo durante el autostart). Degradamos con gracia en vez
 *  de crashear el audit entero. */
function sha256(path: string): string | null {
  try {
    return createHash('sha256').update(readFileSync(path)).digest('hex');
  } catch {
    return null;
  }
}

export function compareSkillTrees(source: string, target: string): SkillTreeComparison {
  return compareTrees(source, target, sha256);
}

function compareTrees(
  source: string,
  target: string,
  sourceDigest: typeof sha256,
): SkillTreeComparison {
  if (!existsSync(source) || !existsSync(target)) {
    return { fresh: false, differences: ['source or target directory is missing'] };
  }
  const sourceFiles = listRelativeFiles(source);
  const targetFiles = listRelativeFiles(target);
  const sourceSet = new Set(sourceFiles);
  const targetSet = new Set(targetFiles);
  const differences: string[] = [];

  for (const file of sourceFiles) {
    if (!targetSet.has(file)) differences.push(`missing:${file}`);
    else {
      const sourceHash = sourceDigest(join(source, file));
      const targetHash = sha256(join(target, file));
      if (sourceHash === null || targetHash === null) differences.push(`unreadable:${file}`);
      else if (sourceHash !== targetHash) {
        differences.push(`changed:${file}`);
      }
    }
  }
  for (const file of targetFiles) {
    if (!sourceSet.has(file)) differences.push(`unexpected:${file}`);
  }
  return { fresh: differences.length === 0, differences };
}

export function nativeSkillSurfaceReady(
  skillCount: number,
  expectedCount: number,
  fresh: boolean,
): boolean {
  return expectedCount > 0 && skillCount >= expectedCount && fresh;
}

export function hasAgentCoverage(actual: number, expected: number): boolean {
  return actual >= expected;
}

const CODEX_MANAGED_IMPECCABLE_EXTRAS = new Set([
  'scripts/detector/browser/injected/index.mjs',
  'scripts/detector/injected/index.mjs',
  'scripts/detector/cli/main.mjs',
  'scripts/detector/design-system.mjs',
  'scripts/detector/detect-antipatterns-browser.js',
  'scripts/detector/detect-antipatterns.mjs',
  'scripts/detector/engines/browser/detect-url.mjs',
  'scripts/detector/engines/regex/detect-text.mjs',
  'scripts/detector/engines/static-html/css-cascade.mjs',
  'scripts/detector/engines/static-html/detect-html.mjs',
  'scripts/detector/engines/visual/screenshot-contrast.mjs',
  'scripts/detector/findings.mjs',
  'scripts/detector/node/file-system.mjs',
  'scripts/detector/profile/profiler.mjs',
  'scripts/detector/registry/antipatterns.mjs',
  'scripts/detector/rules/checks.mjs',
  'scripts/detector/shared/color.mjs',
  'scripts/detector/shared/constants.mjs',
  'scripts/detector/shared/fonts.mjs',
  'scripts/detector/shared/inline-ignores.mjs',
  'scripts/detector/shared/page.mjs',
  'scripts/lib/download-providers.js',
  'scripts/lib/impeccable-config.mjs',
]);

// Guardrail de gasto: un perfil sin límites de contexto deja que el thread crezca
// hasta (>300k tokens/request) y quema la cuota 5h sin compactar (medido 2026-11-17).
function codexTokenProblemsFor(root: string): string[] {
  const configPath = join(root, '.codex', 'config.toml');
  if (!existsSync(configPath)) return ['perfil .codex/config.toml ausente'];
  return codexTokenSafetyProblems(parseTomlScalars(readFileSync(configPath, 'utf8')));
}

function createSkillCheck(root: string) {
  // One source snapshot per audit. Each destination is always read separately.
  const digests = new Map<string, string>();
  function sourceDigest(path: string) {
    const digest = digests.get(path) ?? sha256(path);
    if (digest !== null) digests.set(path, digest);
    return digest;
  }
  return function criticalSkillsFresh(
    targetRoot: string,
    toleratedUnexpected = new Set<string>(),
  ): boolean {
    return CRITICAL_SKILLS.every((skill) => {
      const sourceRoot =
        skill.root === 'opencode' ? join(root, '.opencode', 'skills') : join(root, 'skills');
      const comparison = compareTrees(
        join(sourceRoot, skill.dir),
        join(targetRoot, skill.dir),
        sourceDigest,
      );
      return (
        comparison.differences.every((difference) => {
          if (!difference.startsWith('unexpected:')) return false;
          return toleratedUnexpected.has(`${skill.dir}/${difference.slice('unexpected:'.length)}`);
        }) || comparison.fresh
      );
    });
  };
}

function countFiles(dir: string, fileName: string): number {
  if (!existsSync(dir)) return 0;
  return readdirSync(dir, { recursive: true, withFileTypes: true }).filter(
    (entry) => entry.isFile() && entry.name === fileName,
  ).length;
}

function countMarkdown(dir: string): number {
  if (!existsSync(dir)) return 0;
  return readdirSync(dir, { withFileTypes: true }).filter(
    (entry) => entry.isFile() && entry.name.endsWith('.md'),
  ).length;
}

function readJson(path: string): Record<string, unknown> | null {
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, '')) as Record<string, unknown>;
  } catch {
    return null;
  }
}

function nestedValue(value: unknown, keys: string[]): unknown {
  let current = value;
  for (const key of keys) {
    if (!current || typeof current !== 'object') return undefined;
    current = (current as Record<string, unknown>)[key];
  }
  return current;
}

function hasEngramJsonServer(path: string, containers: string[][]): boolean {
  const config = readJson(path);
  if (!config) return false;
  return containers.some((container) => {
    const servers = nestedValue(config, container);
    if (!servers || typeof servers !== 'object' || Array.isArray(servers)) return false;
    const server = (servers as Record<string, unknown>).engram;
    // Check declaration and shape only; never inspect or serialize server values.
    return Boolean(server && typeof server === 'object' && !Array.isArray(server));
  });
}

function fileContains(path: string, pattern: RegExp): boolean {
  try {
    return existsSync(path) && pattern.test(readFileSync(path, 'utf8'));
  } catch {
    return false;
  }
}

// MiniMax conserva nombres incluso después de quitar un servidor. El panel
// escribe mcp.json y su prueba de conexión no actualiza ese inventario.
function hasMiniMaxLocalEngram(path: string): boolean {
  const config = readJsonOrNull<{ mcpServers?: { engram?: Record<string, unknown> } }>(path);
  const server = config?.mcpServers?.engram;
  if (
    !server ||
    server.enabled !== true ||
    (server.configured !== undefined && server.configured !== true)
  )
    return false;
  const { command, args } = server;
  if (
    (server.type ?? server.transport) !== 'stdio' ||
    typeof command !== 'string' ||
    !isAbsolute(command) ||
    (process.platform === 'win32' && !/^[a-z]:[\\/]/i.test(command)) ||
    !/^engram(?:\.exe)?$/i.test(basename(command)) ||
    !Array.isArray(args) ||
    args[0] !== 'mcp' ||
    !args.every((arg) => typeof arg === 'string')
  )
    return false;
  try {
    return statSync(command).isFile();
  } catch {
    return false;
  }
}

export function hasMiniMaxEngramMcpRuntime(path: string): boolean {
  const config = readJson(path);
  const servers = config?.servers;
  if (!Array.isArray(servers)) return false;
  return servers.some((server) => {
    if (!server || typeof server !== 'object') return false;
    const record = server as Record<string, unknown>;
    if (
      ![record.raw, record.segment].some(
        (name) => typeof name === 'string' && /^(?:configured\/)?engram$/i.test(name),
      )
    )
      return false;
    const tools = record.tools;
    return (
      Array.isArray(tools) &&
      tools.some((tool) => {
        if (!tool || typeof tool !== 'object') return false;
        const toolRecord = tool as Record<string, unknown>;
        return [toolRecord.raw, toolRecord.segment].some(
          (name) => typeof name === 'string' && /^mem_\w+$/.test(name),
        );
      })
    );
  });
}

export function auditTools(
  root = process.cwd(),
  home = homedir(),
  appData = process.env.APPDATA ?? join(home, 'AppData', 'Roaming'),
): ToolAudit[] {
  const sourceAgents = countMarkdown(join(root, '.opencode', 'agents'));
  const expectedSkills = CRITICAL_SKILLS.length;
  const codexSkills = countFiles(join(home, '.codex', 'skills'), 'SKILL.md');
  const minimaxSkills = countFiles(join(home, '.minimax', 'agents', 'mavis', 'skills'), 'SKILL.md');
  const copilotSkills = countFiles(join(root, '.github', 'skills'), 'SKILL.md');
  const antigravitySkills = countFiles(join(root, '.antigravity', 'skills'), 'SKILL.md');
  const criticalSkillsFresh = createSkillCheck(root);
  const codexAssetsFresh = criticalSkillsFresh(
    join(home, '.codex', 'skills'),
    new Set([...CODEX_MANAGED_IMPECCABLE_EXTRAS].map((file) => `impeccable/${file}`)),
  );
  const minimaxAssetsFresh = criticalSkillsFresh(
    join(home, '.minimax', 'agents', 'mavis', 'skills'),
  );
  const copilotAssetsFresh = criticalSkillsFresh(join(root, '.github', 'skills'));
  const antigravityAssetsFresh = criticalSkillsFresh(join(root, '.antigravity', 'skills'));

  const openCodeProfile = existsSync(join(root, 'config', 'tool-opencode.json'));
  const openCodeHostConfig = existsSync(join(root, '.opencode'));
  const openCodePlugin = existsSync(join(home, '.config', 'opencode', 'plugins', 'engram.ts'));
  // OpenCode V2 movio los servers a `mcp.servers.<name>`; el shape V1 (`mcp.<name>`)
  // se descarta en silencio. Mirar solo V1 reportaba "engram ausente" con Engram
  // conectado y 23 tools vivas (medido 2026-11-14). Se aceptan ambos por compatibilidad.
  const openCodeMcp = hasEngramJsonServer(join(home, '.config', 'opencode', 'opencode.json'), [
    ['mcp', 'servers'],
    ['mcp'],
  ]);
  const openCodeSkills = countFiles(join(root, '.opencode', 'skills'), 'SKILL.md');
  const openCodeAssetsFresh = criticalSkillsFresh(join(root, '.opencode', 'skills'));
  const openCodeProblems = [
    !openCodeProfile && 'perfil ausente',
    !openCodeHostConfig && 'directorio .opencode ausente',
    !(openCodePlugin || openCodeMcp) && 'ni plugin ni MCP de Engram (cualquiera de los dos basta)',
    !nativeSkillSurfaceReady(openCodeSkills, expectedSkills, openCodeAssetsFresh) &&
      `skills nativas ${openCodeSkills}/${expectedSkills} incompletas o desactualizadas`,
  ].filter(Boolean);

  const codexTomlCandidates = [
    join(home, '.codex', 'config.toml'),
    join(appData, 'codex', 'config.toml'),
  ];
  const codexMcp = codexTomlCandidates.some((path) =>
    fileContains(path, /\[mcp_servers\.engram\]/),
  );
  const codexInstructions = [
    join(home, '.codex', 'engram-instructions.md'),
    join(appData, 'codex', 'engram-instructions.md'),
  ].some((path) => existsSync(path));
  const codexTokenProblems = codexTokenProblemsFor(root);

  const copilotWorkspaceMcp = hasEngramJsonServer(join(root, '.vscode', 'mcp.json'), [['servers']]);
  const copilotUserMcp = hasEngramJsonServer(join(appData, 'Code', 'User', 'mcp.json'), [
    ['servers'],
  ]);
  const copilotMcp = copilotWorkspaceMcp || copilotUserMcp;
  const copilotHostConfig =
    existsSync(join(root, '.vscode', 'settings.json')) ||
    existsSync(join(root, '.vscode', 'mcp.json'));
  const copilotInstructions = existsSync(join(root, '.github', 'copilot-instructions.md'));
  const antigravityMcp = hasEngramJsonServer(join(home, '.gemini', 'config', 'mcp_config.json'), [
    ['mcpServers'],
    ['servers'],
  ]);
  const antigravityInstructions = fileContains(
    join(home, '.gemini', 'GEMINI.md'),
    /Engram|Memory Protocol/i,
  );
  const minimaxMcp = hasMiniMaxLocalEngram(join(home, '.minimax', 'mcp.json'));
  const historicalOnly =
    !minimaxMcp && hasMiniMaxEngramMcpRuntime(join(home, '.minimax', 'mcp-runtime-names.json'));
  return [
    {
      tool: 'OpenCode',
      status: openCodeProblems.length === 0 ? 'PASS' : 'WARN',
      profile: openCodeProfile,
      hostConfig: openCodeHostConfig,
      agents: sourceAgents,
      skills: openCodeSkills,
      hooks: 'n/a',
      engram: openCodeMcp || openCodePlugin ? 'mcp' : 'missing',
      instructions: openCodePlugin && existsSync(join(root, 'AGENTS.md')),
      assets: openCodeAssetsFresh ? 'fresh' : 'stale',
      hostType: 'desktop',
      detail:
        openCodeProblems.join('; ') ||
        `Desktop workspace, Engram MCP/plugin y skills nativas ${openCodeSkills}/${expectedSkills} frescas`,
    },
    {
      tool: 'Codex',
      status:
        existsSync(join(home, '.codex')) &&
        codexSkills >= expectedSkills &&
        codexAssetsFresh &&
        existsSync(join(root, 'AGENTS.md')) &&
        codexMcp &&
        codexInstructions &&
        codexTokenProblems.length === 0
          ? 'PASS'
          : 'WARN',
      profile: existsSync(join(root, 'config', 'tool-codex.json')),
      hostConfig: existsSync(join(home, '.codex')),
      agents: sourceAgents,
      skills: codexSkills,
      hooks: 'n/a',
      engram: codexMcp ? 'mcp' : 'missing',
      instructions: codexInstructions,
      assets: codexAssetsFresh ? 'fresh' : 'stale',
      hostType: 'desktop IDE',
      detail:
        codexTokenProblems.join('; ') ||
        'AGENTS.md, skills nativas, MCP Engram y configuración de Codex Desktop',
    },
    {
      tool: 'MiniMax Code',
      status:
        existsSync(join(home, '.minimax', 'config.yaml')) &&
        minimaxSkills >= expectedSkills &&
        minimaxAssetsFresh &&
        minimaxMcp &&
        existsSync(join(root, 'AGENTS.md'))
          ? 'PASS'
          : 'WARN',
      profile: existsSync(join(root, 'config', 'tool-minimax.json')),
      hostConfig: existsSync(join(home, '.minimax', 'config.yaml')),
      agents: null,
      skills: minimaxSkills,
      hooks: 'n/a',
      engram: minimaxMcp ? 'mcp' : 'missing',
      instructions: minimaxSkills >= expectedSkills && existsSync(join(root, 'AGENTS.md')),
      assets: minimaxAssetsFresh ? 'fresh' : 'stale',
      hostType: 'desktop IDE/pi-agent',
      detail: minimaxMcp
        ? 'Engram local habilitado en mcp.json. Verificar la conexión con Test connection.'
        : historicalOnly
          ? 'Solo hay evidencia histórica de Engram. Revisar Settings → MCP y mcp.json.'
          : 'Falta una configuración local válida y habilitada de Engram en mcp.json.',
    },
    {
      tool: 'GitHub Copilot',
      status:
        existsSync(join(root, 'config', 'tool-vscode.json')) &&
        copilotHostConfig &&
        copilotSkills >= expectedSkills &&
        copilotAssetsFresh &&
        copilotMcp &&
        copilotInstructions
          ? 'PASS'
          : 'WARN',
      profile: existsSync(join(root, 'config', 'tool-vscode.json')),
      hostConfig: copilotHostConfig,
      agents: null,
      skills: copilotSkills,
      hooks: 'n/a',
      engram: copilotMcp ? 'mcp' : 'missing',
      instructions:
        copilotInstructions && existsSync(join(root, '.github', 'copilot-instructions.md')),
      assets: copilotAssetsFresh ? 'fresh' : 'stale',
      hostType: 'desktop IDE',
      detail: 'GitHub Copilot en IDE de escritorio; workspace skills, MCP e instrucciones',
    },
    {
      tool: 'Antigravity',
      status:
        existsSync(join(root, 'config', 'tool-antigravity.json')) &&
        existsSync(join(root, '.antigravity', 'config.json')) &&
        antigravitySkills >= expectedSkills &&
        antigravityAssetsFresh &&
        antigravityMcp &&
        antigravityInstructions
          ? 'PASS'
          : 'WARN',
      profile: existsSync(join(root, 'config', 'tool-antigravity.json')),
      hostConfig: existsSync(join(root, '.antigravity', 'config.json')),
      agents: null,
      skills: antigravitySkills,
      hooks: 'n/a',
      engram: antigravityMcp ? 'mcp' : 'missing',
      instructions: antigravityInstructions,
      assets: antigravityAssetsFresh ? 'fresh' : 'stale',
      hostType: 'desktop IDE',
      detail: 'Workspace skills, MCP compartido y Memory Protocol',
    },
  ];
}

/**
 * Verifica que un JSON de config MCP sea parseable y declare al menos un
 * server (mcpServers o servers). No inspecciona valores de servidores.
 */
export function jsonHasServers(path: string): boolean {
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as {
      mcpServers?: Record<string, unknown>;
      servers?: Record<string, unknown>;
    };
    const servers = parsed.mcpServers ?? parsed.servers ?? {};
    return Object.keys(servers).length > 0;
  } catch {
    return false;
  }
}

export function evaluateToolAudit(rows: ToolAudit[]): { passed: boolean; detail: string } {
  const byTool = new Map(rows.map((row) => [row.tool, row]));
  const missing = EXPECTED_TOOL_SURFACES.filter((tool) => !byTool.has(tool));
  if (missing.length > 0) {
    return { passed: false, detail: `missing tool surfaces: ${missing.join(', ')}` };
  }

  if (rows.length !== EXPECTED_TOOL_SURFACES.length)
    return { passed: false, detail: 'Unexpected or duplicate client' };
  const nonPassing = EXPECTED_TOOL_SURFACES.map((tool) => byTool.get(tool)!)
    .filter((row) => row.status !== 'PASS')
    .map((row) => `${row.tool}=${row.status} (${row.detail})`);
  if (nonPassing.length > 0) {
    return { passed: false, detail: `non-PASS tools: ${nonPassing.join(', ')}` };
  }

  return {
    passed: true,
    detail: `${EXPECTED_TOOL_SURFACES.length}/${EXPECTED_TOOL_SURFACES.length} desktop IDE configuration surfaces PASS (not runtime task qualification)`,
  };
}

/** Advisory only. Never launch a client or treat a portable copy as an installation. */
export function desktopWarnings(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
) {
  if (platform !== 'win32') return [];
  return ['MiniMax Code', 'Antigravity'].flatMap((tool) => {
    const result = probeLocalClient(
      tool,
      () => {
        throw Error('Desktop check cannot invoke commands');
      },
      env,
      platform,
    );
    if (result.status === 'file-present') return [];
    const reason =
      result.status === 'not-found-in-standard-paths'
        ? 'No se encontró el ejecutable en las rutas estándar de Windows.'
        : 'No se pudo comprobar el ejecutable de Windows.';
    return [tool + ' · ' + reason];
  });
}

function markdown(rows: ToolAudit[], generatedAt: string, warnings: string[]): string {
  const lines = [
    '# Auditoría de interoperabilidad de herramientas',
    '',
    `Generado: ${generatedAt}`,
    '',
    '| IDE | Estado | Tipo | Perfil | Configuración IDE | Agentes | Skills | Assets | Hooks | Engram MCP | Instrucciones |',
    '|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|',
    ...rows.map(
      (row) =>
        `| ${row.tool} | ${row.status} | ${row.hostType} | ${row.profile ? 'sí' : 'no'} | ${row.hostConfig ? 'sí' : 'no'} | ${row.agents ?? 'n/a'} | ${row.skills} | ${row.assets} | ${row.hooks} | ${row.engram} | ${row.instructions ? 'sí' : 'no'} |`,
    ),
    '',
    'Alcance: configuración de proyecto/perfil IDE únicamente; sin probes de comandos de productos ni ejecución de tareas en hosts.',
    ...warnings.map((warning) => '\n- Advertencia · ' + warning),
    '',
    '## Criterio — configuración de IDE, no calificación de tareas ejecutadas',
    '',
    'Este reporte verifica archivos de proyecto/perfil, skills, instrucciones, MCP y hooks declarados. No busca ni ejecuta comandos de productos, no inspecciona versiones instaladas y no prueba una sesión de IDE. Un PASS no acredita inferencia, invocación real de herramientas ni uso de memoria.',
    '',
  ];
  return lines.join('\n');
}

async function main(): Promise<void> {
  let rows = auditTools();
  // CARRERA con el sync: `tool-interoperability-sync` regenera las superficies
  // en paralelo y el audit puede verlas a medio copiar (medido 2026-11-18:
  // exit 1 dentro del autostart, exit 0 standalone). Un re-intento con espera
  // corta distingue "desactualizado" de "a medio regenerar".
  if (rows.some((row) => row.status !== 'PASS' && row.assets === 'stale')) {
    await new Promise((resolve) => setTimeout(resolve, 15000));
    rows = auditTools();
  }
  const generatedAt = new Date().toISOString();
  const scope =
    'desktop IDE project/configuration surfaces only; no product command probes or host task execution';
  const selectorReads = selectorReadbacks(process.cwd());
  const warnings = desktopWarnings();
  console.log(
    JSON.stringify(
      {
        generatedAt,
        scope,
        expectedCriticalSkills: CRITICAL_SKILLS.length,
        tools: rows,
        selectorReads,
        desktopWarnings: warnings,
      },
      null,
      2,
    ),
  );
  if (process.argv.includes('--write')) {
    const day = generatedAt.slice(0, 10);
    const dir = resolve('reports', 'audits');
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, `tool-interoperability-${day}.json`),
      `${JSON.stringify(
        {
          generatedAt,
          scope,
          expectedCriticalSkills: CRITICAL_SKILLS.length,
          tools: rows,
          desktopWarnings: warnings,
        },
        null,
        2,
      )}\n`,
    );
    writeFileSync(
      join(dir, `tool-interoperability-${day}.md`),
      markdown(rows, generatedAt, warnings),
    );
  }
  if (rows.some((row) => row.status !== 'PASS')) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void main();
}
