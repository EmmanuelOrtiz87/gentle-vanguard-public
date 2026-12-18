import assert from 'node:assert/strict';
import test from 'node:test';
import { hostEvidence, recent } from '../../src/tools/mcp-capability-matrix.js';
import type { HostScan } from '../../src/tools/mcp-usage-audit.js';

const key = 'mcp__memory__read_graph';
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
