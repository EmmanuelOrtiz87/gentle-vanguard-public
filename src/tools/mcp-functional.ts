/** Explicit local scenarios, separate from bridge receipts and host telemetry. */
import { resolve } from 'node:path';
import { run } from 'node:test';

/** Positive evidence and errors can coexist across channels. Preserve both. */
export function operationCoverage(
  bridge: { operation: string; receipt: { ok: boolean } | null }[],
  probes: { server: string; reading: { tool: string; status: string } | null }[],
  verified: string[],
) {
  const tested = new Set(verified);
  const signals = new Map<string, string>(
    probes.flatMap(({ server, reading }) =>
      reading ? [[`mcp__${server}__${reading.tool}`, reading.status] as const] : [],
    ),
  );
  const rows = bridge.map(({ operation, receipt }) => {
    const probe = signals.get(operation) ?? null;
    const functional = tested.has(operation);
    return {
      operation,
      functional,
      bridgeOk: receipt?.ok ?? null,
      probe,
      hasEvidence: functional || receipt?.ok === true || probe === 'ok' || probe === 'ok-sin-dato',
    };
  });
  return { rows, missing: rows.filter((row) => !row.hasEvidence).map((row) => row.operation) };
}

const design = ['registered', 'compiled'];
export const scenarios = [
  {
    file: 'mcp-engram',
    names: ['engram: persist and retrieve a synthetic observation in a disposable store'],
    server: 'engram',
    tools: ['mem_save', 'mem_search'],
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
  const groups = scenarios.map(({ file, names, server, tools }) => {
    const matches = names.map((name) =>
      outcomes.filter((row) => row.file === pathFor(file) && row.name === name),
    );
    const passed = matches.every((rows) => rows.length === 1 && rows[0].passed);
    const keys = tools.map((tool) => 'mcp__' + server + '__' + tool);
    return {
      file,
      server,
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
