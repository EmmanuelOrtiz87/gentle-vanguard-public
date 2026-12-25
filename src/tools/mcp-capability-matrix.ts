/** Local by default. --mp-catalog only requests tools/list, never financial records. */
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { opencodeDbPath } from '../tokens/token-ingest/readers.js';
import { copilotEvidence, openCodeEvidence } from './mcp-client-evidence.js';
import { pathToFileURL } from 'node:url';
import { auditTools } from '../integrations/tool-interoperability-audit.js';
import { workspaceWindow } from '../tokens/codex-window.js';
import { auditMcpUsage, type HostScan } from './mcp-usage-audit.js';
import { bridgeReadings, lastReadings, loadDemandMap } from './mcp-suggest.js';

export function hostEvidence(host: HostScan | undefined, operations: string[]) {
  if (!host) return { status: 'no-adapter' };
  if (host.status !== 'measured' || !host.scannedFiles) return { status: 'no-data' };
  const observed = operations.filter((key) => host.toolCalls[key] > 0);
  return {
    status: observed.length ? 'invocation-observed' : 'no-attributable-call',
    observed,
  };
}

export function recent<T>(
  value: T | undefined,
  date: string | undefined,
  start: number,
  end: number,
) {
  const at = Date.parse(date ?? '');
  return value && at >= start && at < end ? value : null;
}

export function matchesHistoryContract(description?: {
  name: string;
  fields: { name: string; type: string; required: boolean }[];
}) {
  return (
    description?.name === 'notifications_history' &&
    description.fields.length === 2 &&
    ['atz', 'application_id'].every((key) =>
      description.fields.some(
        (field) => field.name === key && field.type === 'string' && !field.required,
      ),
    )
  );
}

async function historyCatalog() {
  const { callServer, resolveServer, policyRefusal } = await import('./mcp-call.js');
  const server = 'mercadopago';
  const spec = resolveServer(server);
  if (!spec || spec.transport !== 'http' || policyRefusal(server)) return 'unavailable';
  const result = await callServer(spec, { describe: 'notifications_history' });
  if (!result.ok) return 'unavailable';
  return matchesHistoryContract(result.description) ? 'matched' : 'changed';
}

export async function capabilityMatrix() {
  const days = 7;
  const end = Date.now();
  const start = end - days * 86400000;
  const { intents } = loadDemandMap();
  if (!intents.length) throw Error('Empty MCP demand map');
  const usage = auditMcpUsage(days);
  if (!usage.calibration.pass) throw Error('Uncalibrated invocation detector');
  const clients = auditTools();
  const map = intents.map((i) => ({
    ...i,
    tools: [...new Set([...i.tools, ...(i.probe ? [i.probe.tool] : [])])],
  }));
  const probes = lastReadings(map, process.cwd(), end);
  const receipts = await bridgeReadings(map, process.cwd(), end);
  const operations = [
    ...new Set(map.flatMap((i) => i.tools.map((tool) => `mcp__${i.server}__${tool}`))),
  ];
  const window = workspaceWindow(start, end);
  const native = new Map([
    ['OpenCode', openCodeEvidence(opencodeDbPath(), operations, start, end)],
    [
      'GitHub Copilot',
      await copilotEvidence(join(homedir(), '.copilot', 'session-state'), operations, start, end),
    ],
  ]);
  return {
    start: window.start,
    endExclusive: window.endExclusive,
    scope:
      'Host scans are local samples across projects. Calls do not establish success. Workspace profiles cannot be attributed to bridge receipts.',
    clients: clients.map(({ tool, status, engram }) => ({
      tool,
      configuration: status,
      engram,
      invocation:
        native.get(tool) ??
        hostEvidence(
          usage.hosts.find((h) => h.host === tool),
          operations,
        ),
    })),
    codexWorkspaceProfiles: Object.entries(window.profiles).map(([profile, row]) => ({
      profile,
      calls: row.calls,
      sessions: row.sessions,
    })),
    telemetry: {
      malformed: window.malformed,
      unscoped: window.unscoped,
      duplicates: window.duplicates,
    },
    probes: map.map((i) => {
      const p = probes.get(i.id);
      return { server: i.server, reading: recent(p, p?.generatedAt, start, end) };
    }),
    bridge: operations.map((key) => {
      const r = receipts.get(key);
      return { operation: key, receipt: recent(r, r?.at, start, end) };
    }),
  };
}

type Scenarios = typeof import('./mcp-functional.js');
type Matrix = Awaited<ReturnType<typeof capabilityMatrix>> & {
  functional?: Awaited<ReturnType<Scenarios['runScenarios']>>;
  coverage?: ReturnType<Scenarios['operationCoverage']>;
  contractOnly?: Record<string, string>;
};

/** Best positive signal per untested operation. A receipt may still be empty. */
export function pendingEvidence({ rows }: NonNullable<Matrix['coverage']>) {
  const pending = {
    directProbeWithData: 0,
    directReceipt: 0,
    emptyDirectProbe: [] as string[],
    cacheOnly: [] as string[],
    uncertainSource: [] as string[],
  };
  for (const row of rows) {
    if (row.functional || !row.hasEvidence) continue;
    const probeOk = row.probe === 'ok' || row.probe === 'ok-sin-dato';
    if (row.directProbeWithData) pending.directProbeWithData++;
    else if (row.bridgeOk && row.bridgeSource === 'direct') pending.directReceipt++;
    else if (row.probe === 'ok-sin-dato' && row.probeSource === 'direct')
      pending.emptyDirectProbe.push(row.operation);
    else if (
      (!row.bridgeOk || row.bridgeSource === 'cache') &&
      (!probeOk || row.probeSource === 'cache')
    )
      pending.cacheOnly.push(row.operation);
    else pending.uncertainSource.push(row.operation);
  }
  return pending;
}

/** Suppress routine rows only. An isolated success never hides a live error. */
export function summarizeMatrix({ bridge, probes, functional, coverage, ...context }: Matrix) {
  return {
    ...context,
    probes: {
      total: probes.length,
      exceptions: probes.filter(
        ({ reading: r }) => r?.status !== 'ok' || r.sources?.at(-1) !== 'direct' || r.attempts > 1,
      ),
    },
    bridge: {
      total: bridge.length,
      withoutReceipt: bridge.filter((r) => !r.receipt).length,
      exceptions: bridge.filter(({ receipt: r }) => r && (!r.ok || r.source !== 'direct')),
    },
    functional: functional && {
      passed: functional.passed,
      verified: functional.verified.length,
      syntheticBridge: functional.groups
        .filter((g) => g.syntheticBridge && g.passed)
        .flatMap((g) => g.operations),
      unverified: functional.unverified.length,
      exceptions: functional.groups.filter((g) => !g.passed || g.unmapped.length),
    },
    coverage: coverage && {
      withEvidence: coverage.rows.filter((r) => r.hasEvidence).length,
      pendingWithEvidence: pendingEvidence(coverage),
      missing: coverage.missing,
    },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const print = (value: Matrix) =>
    console.log(
      JSON.stringify(process.argv.includes('--summary') ? summarizeMatrix(value) : value, null, 2),
    );
  const local = await capabilityMatrix();
  const report = process.argv.includes('--mp-catalog')
    ? {
        ...local,
        contractOnly: { mcp__mercadopago__notifications_history: await historyCatalog() },
      }
    : local;
  if (
    ['--functional', '--functional-ollama', '--functional-connected'].some((flag) =>
      process.argv.includes(flag),
    )
  ) {
    const { runScenarios, operationCoverage } = await import('./mcp-functional.js');
    const functional = await runScenarios(report.bridge.map((r) => r.operation));
    const coverage = operationCoverage(report.bridge, report.probes, functional.verified);
    print({ ...report, functional, coverage });
    if (!functional.passed) process.exitCode = 1;
  } else print(report);
}
