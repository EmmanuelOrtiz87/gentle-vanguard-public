/** Local report only. No model calls, prompts, tool payloads or changes to routing. */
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

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const report = await capabilityMatrix();
  if (process.argv.includes('--functional') || process.argv.includes('--functional-ollama')) {
    const { runScenarios, operationCoverage } = await import('./mcp-functional.js');
    const functional = await runScenarios(report.bridge.map((r) => r.operation));
    const coverage = operationCoverage(report.bridge, report.probes, functional.verified);
    console.log(JSON.stringify({ ...report, functional, coverage }, null, 2));
    if (!functional.passed) process.exitCode = 1;
  } else console.log(JSON.stringify(report, null, 2));
}
