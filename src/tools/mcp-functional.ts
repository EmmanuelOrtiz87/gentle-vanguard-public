/** Explicit local scenarios, separate from bridge receipts and host telemetry. */
import { resolve } from 'node:path';
import { run } from 'node:test';

/** Positive evidence and errors can coexist across channels. Preserve both. */
export function operationCoverage(
  bridge: { operation: string; receipt: { ok: boolean; source?: string } | null }[],
  probes: {
    server: string;
    reading: { tool: string; status: string; sources?: string[] } | null;
  }[],
  verified: string[],
) {
  const tested = new Set(verified);
  const signals = new Map<string, NonNullable<(typeof probes)[number]['reading']>>(
    probes.flatMap(({ server, reading }) =>
      reading ? [[`mcp__${server}__${reading.tool}`, reading] as const] : [],
    ),
  );
  const rows = bridge.map(({ operation, receipt }) => {
    const reading = signals.get(operation);
    const probe = reading?.status ?? null;
    const functional = tested.has(operation);
    return {
      operation,
      functional,
      bridgeOk: receipt?.ok ?? null,
      bridgeSource: receipt?.source ?? null,
      probeSource: reading?.sources?.at(-1) ?? null,
      directProbeWithData: probe === 'ok' && reading?.sources?.at(-1) === 'direct',
      probe,
      hasEvidence: functional || receipt?.ok === true || probe === 'ok' || probe === 'ok-sin-dato',
    };
  });
  return { rows, missing: rows.filter((row) => !row.hasEvidence).map((row) => row.operation) };
}

const design = ['registered', 'compiled'];
export const scenarios = [
  {
    file: 'mcp-history-offline',
    names: ['history: exercise the bridge against synthetic notifications over local stdio'],
    server: 'mercadopago',
    tools: ['notifications_history'],
    syntheticBridge: true,
  },
  {
    file: 'mcp-providers',
    names: ['context7: resolve a library and query its synthetic documentation'],
    server: 'context7',
    tools: ['resolve-library-id', 'query-docs'],
  },
  {
    file: 'mcp-state',
    names: ['harness: inspect isolated rules and adopted lessons'],
    server: 'harness',
    tools: ['harness_doctor', 'harness_rules_audit', 'harness_experience'],
  },
  {
    file: 'mcp-state',
    names: ['fetch: parse synthetic reader and search responses offline'],
    server: 'fetch-server',
    tools: ['fetch_url', 'search_web', 'fetch_info'],
  },
  {
    file: 'mcp-state',
    names: ['stack: inspect disposable facts, apps, agents, git and Nexus schema'],
    server: 'stack',
    tools: [
      'stack_info',
      'stack_apps_list',
      'stack_apps_affected',
      'stack_apps_audit',
      'stack_validate',
      'stack_opencode_agents',
      'stack_git_status',
      'stack_nexus_schema',
    ],
  },
  {
    file: 'mcp-codegraph',
    names: ['codegraph: navigate a disposable indexed call chain'],
    server: 'codegraph',
    tools: [
      'codegraph_status',
      'codegraph_search',
      'codegraph_context',
      'codegraph_callers',
      'codegraph_impact',
    ],
  },
  {
    file: 'mcp-state',
    names: ['lsp: resolve a symbol and diagnose a synthetic type mismatch'],
    server: 'lsp-server',
    tools: ['go_to_definition', 'find_references', 'get_hover_info', 'get_diagnostics'],
  },
  {
    file: 'mcp-analytics',
    names: ['analytics: synthetic Jira search, cache and fallback report'],
    server: 'gv-analytics-atlassian',
    tools: ['gv_atlassian_search', 'gv_analytics_analyze', 'gv_analytics_connection_status'],
  },
  {
    file: 'mcp-engram',
    names: ['engram: persist and retrieve a synthetic observation in a disposable store'],
    server: 'engram',
    tools: ['mem_save', 'mem_search', 'mem_context', 'mem_get_observation'],
  },
  {
    file: 'mcp-state',
    names: ['filesystem bridge writes, previews and applies an edit in a disposable directory'],
    server: 'filesystem',
    tools: ['write_file', 'edit_file', 'read_file', 'list_directory'],
  },
  {
    file: 'mcp-state',
    names: [
      'skill-server: discover an example and retrieve a generated document without a command',
    ],
    server: 'skill-server',
    tools: ['list_skills', 'search_skills', 'get_skill', 'execute_skill'],
  },
  {
    file: 'mcp-state',
    names: ['memory: private graph survives restart and supports all nine operations'],
    server: 'memory',
    tools: ['create_entities', 'search_nodes', 'read_graph'],
  },
  {
    file: 'mcp-state',
    names: ['sequential-thinking: five operations in one connection, no state across restarts'],
    server: 'sequential-thinking',
    tools: ['think_sequential', 'list_thought_chains', 'get_thought_chain', 'get_thought_summary'],
  },
  {
    file: 'mcp-chrome',
    names: [
      'chrome-devtools: verify a click, DOM change, console message and PNG in isolated Chrome',
    ],
    server: 'chrome-devtools',
    tools: ['list_pages', 'click', 'evaluate_script', 'get_console_message', 'take_screenshot'],
  },
  {
    file: 'mcp-components',
    names: design.map(
      (mode) => 'design MCP serves canonical tokens and design document (' + mode + ')',
    ),
    server: 'gv-design-system',
    tools: ['list_tokens', 'get_design_md'],
  },
  {
    file: 'mcp-components',
    names: design.map(
      (mode) => 'design MCP reads the seven React interfaces from the repo root (' + mode + ')',
    ),
    server: 'gv-design-system',
    tools: ['get_component'],
  },
  {
    file: 'mcp-design-audit',
    names: design.map(
      (mode) =>
        'design audit distinguishes findings, invalid filters and missing files (' + mode + ')',
    ),
    server: 'gv-design-system',
    tools: ['audit_design'],
  },
];
// Explicit opt-in: paired relay, local analysis provider and OAuth. Never call history.
if (process.argv.includes('--functional-connected')) {
  scenarios.push(
    {
      file: 'mcp-providers',
      names: ['browse: check connection and evaluate arithmetic without a tab'],
      server: 'browse',
      tools: ['status', 'execute'],
    },
    {
      file: 'mcp-providers',
      names: ['rea: open a disposable native program without running it'],
      server: 'rea',
      tools: ['open_binary'],
    },
    {
      file: 'mcp-providers',
      names: ['mercadopago: read documentation and general quality requirements'],
      server: 'mercadopago',
      tools: ['search_documentation', 'quality_checklist'],
    },
  );
}
if (process.argv.includes('--functional-ollama')) {
  scenarios.push({
    file: 'mcp-state',
    names: ['harness: local Ollama completes an isolated MCP loop and records its ledger'],
    server: 'harness',
    tools: ['harness_loop_run'],
  });
}
const pathFor = (file: string) => resolve('tests/integration', file + '.test.ts');
type Outcome = { file: string; name: string; passed: boolean };

export function summarizeScenarios(
  operations: string[],
  outcomes: Outcome[],
  suitePassed: boolean,
) {
  const groups = scenarios.map(({ file, names, server, tools, syntheticBridge }) => {
    const matches = names.map((name) =>
      outcomes.filter((row) => row.file === pathFor(file) && row.name === name),
    );
    const passed = matches.every((rows) => rows.length === 1 && rows[0].passed);
    const keys = tools.map((tool) => 'mcp__' + server + '__' + tool);
    return {
      file,
      server,
      syntheticBridge,
      passed,
      operations: keys.filter((key) => operations.includes(key)),
      unmapped: keys.filter((key) => !operations.includes(key)),
    };
  });
  const verified = new Set(groups.filter((g) => g.passed).flatMap((g) => g.operations));
  return {
    passed: suitePassed && groups.every((g) => g.passed && !g.unmapped.length),
    groups,
    verified: operations.filter((key) => verified.has(key)),
    unverified: operations.filter((key) => !verified.has(key)),
  };
}

export async function runScenarios(operations: string[]) {
  const files = [...new Set(scenarios.map((s) => pathFor(s.file)))];
  const outcomes: Outcome[] = [];
  let success = false;
  for await (const event of run({ files, isolation: 'none', concurrency: 1 })) {
    if (event.type === 'test:summary') success = event.data.success;
    if (event.type !== 'test:pass' && event.type !== 'test:fail') continue;
    const data = event.data;
    if (data.nesting !== 0 || !data.file) continue;
    outcomes.push({
      file: data.file,
      name: data.name,
      passed: event.type === 'test:pass' && !data.skip && !data.todo,
    });
  }
  return summarizeScenarios(operations, outcomes, success);
}
