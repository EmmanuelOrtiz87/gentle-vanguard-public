#!/usr/bin/env node
/** Generate canonical stack facts from live config, filesystem, and Nexus schema. */
import Database from 'better-sqlite3';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { CRITICAL_SKILLS } from '../integrations/zcode-sync.js';

interface StackFacts {
  generatedAt: string;
  packageVersion: string;
  runtime: { node: string; packageManager: string };
  nexus: { tables: number; migrations: number; rows: number; journalMode: string };
  budgets: {
    daily: number;
    perSession: number;
    perAgent: number;
    softThreshold: number;
    hardThreshold: number;
  };
  agents: { opencode: number };
  skills: { canonical: number; indexed: number; mirrors: string[]; critical: number };
  watchtower: { checks: number; components: number };
  governance: { ruleFiles: number };
  tooling: { npmScripts: number; typescriptFiles: number; testFiles: number };
  pipeline: {
    autostartSteps: number;
    autostartStepsEnabled: number;
    autostartStepsPhase1: number;
  };
  tools: string[];
}

/** Count entries in the `const checks = [...]` array of the maintenance watchtower. */
function countWatchtowerChecks(root: string): number {
  const file = join(root, 'src/core/maintenance-watchtower.ts');
  if (!existsSync(file)) return 0;
  const source = readFileSync(file, 'utf8');
  const start = source.indexOf('const checks = [');
  if (start < 0) return 0;
  const end = source.indexOf('];', start);
  if (end < 0) return 0;
  return (source.slice(start, end).match(/^\s*check[A-Z]\w*\s*,?\s*$/gm) || []).length;
}

/**
 * Count the watchtower COMPONENTS (the subsystems the watchtower watches).
 *
 * POR QUE ESTE HECHO EXISTE SEPARADO DEL DE CHECKS
 * Son dos numeros distintos y confundirlos produce una afirmacion falsa:
 * - `checks` = funciones de check registradas (38). Es el total del array.
 * - `components` = subsistemas vigilados (36). Es lo que el watchtower mira.
 *
 * El reconciler de presentaciones reescribia "N componentes vigilados" con el
 * numero de CHECKS, asi que los decks anunciaban "38 componentes" cuando hay
 * 36. El numero de componentes se cuenta en los `addResult('componente')`:
 * los componentes que el watchtower nombra al reportar.
 */
export function countWatchtowerComponents(root: string): number {
  const dir = join(root, 'src', 'core', 'watchtower');
  const files: string[] = [];
  try {
    for (const name of readdirSync(dir)) {
      if (name.endsWith('.ts')) files.push(join(dir, name));
    }
  } catch {
    return 0;
  }
  const orchestrator = join(root, 'src', 'core', 'maintenance-watchtower.ts');
  if (existsSync(orchestrator)) files.push(orchestrator);
  const components = new Set<string>();
  const re = /addResult\(\s*'([a-z0-9][a-z0-9-]*)'/g;
  for (const file of files) {
    const source = readFileSync(file, 'utf8');
    let match: RegExpExecArray | null;
    while ((match = re.exec(source)) !== null) {
      // `system` es el contenedor de error, no un componente vigilado.
      if (match[1] === 'system') continue;
      components.add(match[1]);
    }
  }
  return components.size;
}

/** Recursively count files with the given extension under a directory. */
function countFiles(dir: string, extension: string): number {
  if (!existsSync(dir)) return 0;
  let total = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) total += countFiles(full, extension);
    else if (entry.name.endsWith(extension)) total += 1;
  }
  return total;
}

function readJson<T>(path: string): T {
  return JSON.parse(readFileSync(path, 'utf8')) as T;
}

export function collectStackFacts(root = process.cwd()): StackFacts {
  const resolved = resolve(root);
  const pkg = readJson<{
    version: string;
    packageManager?: string;
    scripts?: Record<string, string>;
  }>(join(resolved, 'package.json'));
  const budget = readJson<{
    tokenBudget: { limits: StackFacts['budgets'] };
  }>(join(resolved, 'config', 'token-budget-guard.json'));
  const embedding = readJson<{
    metadata: { totalSkills: number };
    skills: Array<{ name: string }>;
  }>(join(resolved, '.atl', 'skill-embeddings.json'));
  const agentDir = join(resolved, '.opencode', 'agents');
  const tools = readdirSync(join(resolved, 'config'))
    .filter((name) => /^tool-.+\.json$/.test(name))
    .map((name) => name.slice(5, -5))
    .sort();
  const canonicalSkills = readdirSync(join(resolved, 'skills'), { withFileTypes: true })
    .filter(
      (entry) =>
        entry.isDirectory() && existsSync(join(resolved, 'skills', entry.name, 'SKILL.md')),
    )
    .map((entry) => entry.name);
  const canonicalSet = new Set(canonicalSkills);
  const mirrorSkills = embedding.skills
    .map((skill) => skill.name)
    .filter((name) => !canonicalSet.has(name))
    .sort();

  const db = new Database(join(resolved, '.runtime', 'gentle-vanguard.db'), {
    readonly: true,
    fileMustExist: true,
  });
  try {
    const migrations = (
      db.prepare('SELECT COUNT(*) count FROM _migrations').get() as { count: number }
    ).count;
    const tableNames = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
      .all() as Array<{ name: string }>;
    let rows = 0;
    for (const { name } of tableNames) {
      const escaped = name.replace(/"/g, '""');
      rows += (db.prepare(`SELECT COUNT(*) count FROM "${escaped}"`).get() as { count: number })
        .count;
    }
    const journalMode = (db.pragma('journal_mode', { simple: true }) as string).toUpperCase();
    return {
      generatedAt: new Date().toISOString(),
      packageVersion: pkg.version,
      runtime: { node: process.version, packageManager: pkg.packageManager ?? 'unknown' },
      nexus: { tables: tableNames.length, migrations, rows, journalMode },
      budgets: budget.tokenBudget.limits,
      agents: {
        opencode: existsSync(agentDir)
          ? readdirSync(agentDir).filter((name) => name.endsWith('.md')).length
          : 0,
      },
      skills: {
        canonical: canonicalSkills.length,
        indexed: embedding.metadata.totalSkills,
        mirrors: mirrorSkills,
        critical: CRITICAL_SKILLS.length,
      },
      watchtower: {
        checks: countWatchtowerChecks(resolved),
        components: countWatchtowerComponents(resolved),
      },
      governance: {
        ruleFiles: readdirSync(join(resolved, 'rules')).filter(
          (name) => name.endsWith('.md') && !name.startsWith('README'),
        ).length,
      },
      tooling: {
        npmScripts: Object.keys(pkg.scripts ?? {}).length,
        typescriptFiles: countFiles(join(resolved, 'src'), '.ts'),
        testFiles: countFiles(join(resolved, 'tests'), '.test.ts'),
      },
      pipeline: (() => {
        const file = join(resolved, 'config/session-autostart.config.json');
        if (!existsSync(file))
          return { autostartSteps: 0, autostartStepsEnabled: 0, autostartStepsPhase1: 0 };
        const steps =
          (
            JSON.parse(readFileSync(file, 'utf8')) as {
              pipeline?: { steps?: Array<{ enabled?: boolean; phase?: number }> };
            }
          ).pipeline?.steps ?? [];
        return {
          autostartSteps: steps.length,
          autostartStepsEnabled: steps.filter((step) => step.enabled !== false).length,
          autostartStepsPhase1: steps.filter((step) => step.phase === 1).length,
        };
      })(),
      tools,
    };
  } finally {
    db.close();
  }
}

function stableFacts(facts: StackFacts) {
  return {
    packageVersion: facts.packageVersion,
    packageManager: facts.runtime.packageManager,
    nexus: {
      tables: facts.nexus.tables,
      migrations: facts.nexus.migrations,
      journalMode: facts.nexus.journalMode,
    },
    budgets: facts.budgets,
    agents: facts.agents,
    skills: facts.skills,
    watchtower: facts.watchtower,
    governance: facts.governance,
    tooling: facts.tooling,
    pipeline: facts.pipeline,
    tools: facts.tools,
  };
}

function renderMarkdown(facts: StackFacts): string {
  return `# Gentle-Vanguard Stack Facts

> Generated from live configuration and Nexus. Do not edit manually.

- Generated: \`${facts.generatedAt}\`
- Stack version: \`${facts.packageVersion}\`
- Runtime: \`${facts.runtime.node}\`, \`${facts.runtime.packageManager}\`
- Nexus: \`${facts.nexus.tables}\` tables, \`${facts.nexus.migrations}\` migrations, \`${facts.nexus.rows}\` rows, \`${facts.nexus.journalMode}\`
- Token budgets: daily \`${facts.budgets.daily}\`, session \`${facts.budgets.perSession}\`, agent \`${facts.budgets.perAgent}\`
- OpenCode agents: \`${facts.agents.opencode}\`
- Skills: \`${facts.skills.canonical}\` canonical, \`${facts.skills.indexed}\` indexed, \`${facts.skills.critical}\` critical${facts.skills.mirrors.length > 0 ? ` (indexed-only: ${facts.skills.mirrors.map((mirror) => `\`${mirror}\``).join(', ')})` : ''}
- Watchtower: \`${facts.watchtower.checks}\` registered checks (the subset executed depends on the environment)
- Governance: \`${facts.governance.ruleFiles}\` rule files in \`rules/\`
- Tooling: \`${facts.tooling.npmScripts}\` npm scripts, \`${facts.tooling.typescriptFiles}\` TypeScript files under \`src/\`, \`${facts.tooling.testFiles}\` test files under \`tests/\`
- Session pipeline: \`${facts.pipeline.autostartSteps}\` steps in \`config/session-autostart.config.json\` (\`${facts.pipeline.autostartStepsEnabled}\` enabled)
- Tool profiles: ${facts.tools.map((tool) => `\`${tool}\``).join(', ')}
`;
}

function main(): void {
  const root = process.cwd();
  const jsonPath = resolve(root, 'docs', 'generated', 'stack-facts.json');
  const markdownPath = resolve(root, 'docs', 'generated', 'STACK-FACTS.md');
  const facts = collectStackFacts(root);
  if (process.argv.includes('--check')) {
    if (!existsSync(jsonPath)) {
      console.error('[STACK-FACTS] Missing generated facts. Run npm run stack:facts.');
      process.exitCode = 1;
      return;
    }
    const stored = readJson<StackFacts>(jsonPath);
    const previous = stableFacts(stored);
    const current = stableFacts(facts);
    const matches = JSON.stringify(previous) === JSON.stringify(current);
    console.log(`[STACK-FACTS] ${matches ? 'PASS' : 'DRIFT'}`);
    if (!matches) {
      const fields = (Object.keys(current) as Array<keyof typeof current>).filter(
        (key) => JSON.stringify(previous[key]) !== JSON.stringify(current[key]),
      );
      console.error(
        `[STACK-FACTS] Revisar ${fields.join(', ')} antes de ejecutar npm run stack:facts.`,
      );
      process.exitCode = 1;
    }
    return;
  }
  mkdirSync(resolve(root, 'docs', 'generated'), { recursive: true });
  writeFileSync(jsonPath, `${JSON.stringify(facts, null, 2)}\n`);
  writeFileSync(markdownPath, renderMarkdown(facts));
  console.log(JSON.stringify(facts, null, 2));
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main();
