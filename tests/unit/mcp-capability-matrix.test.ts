import assert from 'node:assert/strict';
import test from 'node:test';
import {
  hostEvidence,
  summarizeMatrix,
  pendingEvidence,
  recent,
  matchesHistoryContract,
} from '../../src/tools/mcp-capability-matrix.js';
import type { HostScan } from '../../src/tools/mcp-usage-audit.js';

const key = 'mcp__memory__read_graph';
test('summary retains cached and empty probes, failed receipts and contract-only gaps', () => {
  const receipt = { at: 'today', tool: 'read_graph', source: 'direct' as const, ok: true };
  const bridge = [
    { operation: key, receipt },
    { operation: 'failed', receipt: { ...receipt, ok: false } },
    { operation: 'gap', receipt: null },
  ];
  const reading = {
    generatedAt: 'today',
    tool: 'read_graph',
    ms: 2,
    attempts: 1,
    status: 'ok',
    sources: ['direct'],
  } as const;
  const report = summarizeMatrix({
    start: 'a',
    endExclusive: 'b',
    scope: 'local',
    clients: [],
    codexWorkspaceProfiles: [],
    telemetry: { malformed: 0, unscoped: 0, duplicates: 0 },
    bridge,
    probes: [
      { server: 'memory', reading: { ...reading, sources: ['direct'] } },
      { server: 'cached', reading: { ...reading, sources: ['cache'] } },
      { server: 'empty', reading: { ...reading, status: 'ok-sin-dato', sources: ['direct'] } },
      { server: 'absent', reading: null },
    ],
    contractOnly: { gap: 'matched' },
    coverage: operationCoverage(bridge, [], ['failed']),
    functional: summarizeScenarios([key], [], false),
  });
  assert.deepEqual(
    report.probes.exceptions.map((p) => p.server),
    ['cached', 'empty', 'absent'],
  );
  assert.deepEqual(report.bridge.exceptions, [bridge[1]]);
  assert.equal(report.functional?.passed, false);
  assert.ok(report.functional?.exceptions.length);
  assert.equal(report.coverage?.withEvidence, 2);
  assert.deepEqual(report.coverage?.missing, ['gap']);
  assert.equal(report.coverage?.pendingWithEvidence.directReceipt, 1);
  assert.equal(report.contractOnly?.gap, 'matched');
});
test('pending signals separate cached, empty, direct and unattributed successes', () => {
  const tools = ['cached', 'empty', 'both', 'unknown', 'tested', 'missing', 'failed'];
  const coverage = operationCoverage(
    tools.map((tool) => ({
      operation: 'mcp__demo__' + tool,
      receipt:
        tool === 'unknown' ? { ok: true } : tool === 'both' ? { ok: true, source: 'direct' } : null,
    })),
    tools
      .filter((tool) => tool !== 'missing')
      .map((tool) => ({
        server: 'demo',
        reading: {
          tool,
          status: tool === 'empty' ? 'ok-sin-dato' : tool === 'failed' ? 'timeout' : 'ok',
          sources: ['both', 'empty'].includes(tool) ? ['cache', 'direct'] : ['cache'],
        },
      })),
    ['mcp__demo__tested'],
  );
  assert.deepEqual(pendingEvidence(coverage), {
    directProbeWithData: 1,
    directReceipt: 0,
    cacheOnly: ['mcp__demo__cached'],
    emptyDirectProbe: ['mcp__demo__empty'],
    uncertainSource: ['mcp__demo__unknown'],
  });
  assert.deepEqual(coverage.missing, ['mcp__demo__missing', 'mcp__demo__failed']);
});
const host: HostScan = {
  host: 'test',
  source: 'fixture',
  status: 'measured',
  scannedFiles: 1,
  toolCalls: { exec: 1, [key + 'x']: 2 },
  resultSideCalls: { [key]: 1 },
};

test('missing adapter and missing samples are distinct from an unattributed call', () => {
  assert.equal(hostEvidence(undefined, [key]).status, 'no-adapter');
  assert.equal(hostEvidence({ ...host, scannedFiles: 0 }, [key]).status, 'no-data');
  assert.equal(hostEvidence({ ...host, status: 'no-data' }, [key]).status, 'no-data');
  assert.equal(hostEvidence(host, [key]).status, 'no-attributable-call');
});

test('only mapped, exact calls leave the detector and none imply success', () => {
  assert.deepEqual(hostEvidence({ ...host, toolCalls: { [key]: 2, private: 1 } }, [key]), {
    status: 'invocation-observed',
    observed: [key],
  });
});

test('invalid, old and future receipts never count and failures stay visible', () => {
  const failure = { ok: false };
  for (const date of ['bad', undefined, ...[9, 20, 21].map((t) => new Date(t).toISOString())])
    assert.equal(recent(failure, date, 10, 20), null);
  assert.equal(recent(failure, new Date(10).toISOString(), 10, 20), failure);
});

import { resolve } from 'node:path';
import {
  operationCoverage,
  summarizeScenarios,
  scenarios,
} from '../../src/tools/mcp-functional.js';

test('history schema is only catalog evidence and must match both optional inputs', () => {
  const fields = ['application_id', 'atz'].map((name) => ({
    name,
    type: 'string',
    required: false,
  }));
  const name = 'notifications_history';
  assert.ok(matchesHistoryContract({ name, fields }));
  assert.ok(!matchesHistoryContract({ name, fields: fields.slice(1) }));
  assert.ok(
    !matchesHistoryContract({ name, fields: [fields[0], { ...fields[1], required: true }] }),
  );
  assert.ok(!matchesHistoryContract({ name: 'other', fields }));
  assert.ok(!matchesHistoryContract());
});

test('cached, empty and failed probes never establish a direct probe with data', () => {
  for (const [status, source, expected] of [
    ['ok', 'direct', true],
    ['ok', 'cache', false],
    ['ok-sin-dato', 'direct', false],
    ['timeout', 'direct', false],
  ] as const) {
    const report = operationCoverage(
      [{ operation: 'mcp__fixture__read', receipt: { ok: true, source: 'cache' } }],
      [{ server: 'fixture', reading: { tool: 'read', status, sources: [source] } }],
      [],
    );
    assert.equal(report.rows[0].directProbeWithData, expected);
    assert.equal(report.rows[0].bridgeSource, 'cache');
    assert.equal(report.rows[0].functional, false);
  }
});

test('functional evidence requires all matching passes from the right files and exact operations', () => {
  const outcomes = scenarios.flatMap((group) =>
    group.names.map((name) => ({
      file: resolve('tests/integration', group.file + '.test.ts'),
      name,
      passed: true,
    })),
  );
  const operations = scenarios.flatMap((group) =>
    group.tools.map((tool) => 'mcp__' + group.server + '__' + tool),
  );
  const extra = 'mcp__chrome-devtools__click_other';
  const complete = summarizeScenarios([...operations, extra], outcomes, true);
  assert.equal(complete.passed, true);
  assert.deepEqual(complete.unverified, [extra]);
  const history = 'mcp__mercadopago__notifications_history';
  assert.deepEqual(
    complete.groups.filter((g) => g.syntheticBridge).flatMap((g) => g.operations),
    [history],
  );
  const withoutFixture = outcomes.filter(
    (row) => !row.file.endsWith('mcp-history-offline.test.ts'),
  );
  assert.deepEqual(summarizeScenarios(operations, withoutFixture, true).unverified, [history]);
  assert.equal(summarizeScenarios(operations, outcomes, false).passed, false);
  assert.equal(summarizeScenarios(operations.slice(1), outcomes, true).passed, false);
  const last = outcomes.at(-1)!;
  const rest = outcomes.slice(0, -1);
  for (const rows of [
    rest,
    [...rest, { ...last, file: 'other.ts' }],
    [...rest, { ...last, passed: false }],
    [...outcomes, last],
  ]) {
    const partial = summarizeScenarios(operations, rows, true);
    assert.ok(!partial.passed);
    assert.ok(partial.unverified.includes('mcp__gv-design-system__audit_design'));
    assert.ok(partial.verified.includes('mcp__chrome-devtools__click'));
  }
});

test('coverage keeps failures visible and never credits a sibling tool or a timeout', () => {
  const report = operationCoverage(
    [
      { operation: key, receipt: { ok: false } },
      { operation: key + '2', receipt: null },
      { operation: 'mcp__other__read_graph', receipt: null },
      { operation: 'mcp__other__write', receipt: { ok: true } },
      { operation: 'mcp__other__click', receipt: { ok: false } },
    ],
    [
      { server: 'memory', reading: { tool: 'read_graph', status: 'ok-sin-dato' } },
      { server: 'other', reading: { tool: 'read_graph', status: 'timeout' } },
    ],
    ['mcp__other__click'],
  );
  assert.deepEqual(report.missing, [key + '2', 'mcp__other__read_graph']);
  assert.equal(report.rows[0].bridgeOk, false);
  assert.equal(report.rows[4].functional, true);
  assert.equal(report.rows[4].bridgeOk, false);
});
