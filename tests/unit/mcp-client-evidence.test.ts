import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import test, { type TestContext } from 'node:test';
import { copilotEvidence, openCodeEvidence } from '../../src/tools/mcp-client-evidence.js';

function temp(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'gv-mcp-client-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const key = 'mcp__engram__mem_search';
const other = 'mcp__engram__mem_save';
test('OpenCode reads only mapped invocation names in [start,end), including failures', (t) => {
  const path = join(temp(t), 'opencode.db');
  const db = new Database(path);
  try {
    db.exec('CREATE TABLE part(time_created INTEGER, data TEXT)');
    const row = db.prepare('INSERT INTO part VALUES (?,?)');
    for (const [at, tool, type, status] of [
      [10, 'engram_mem_search', 'tool', 'error'],
      [9, 'engram_mem_save', 'tool', 'completed'],
      [20, 'engram_mem_save', 'tool', 'running'],
      [11, 'engram_mem_save', 'text', 'completed'],
      [11, 'engram_mem_save', 'tool', 'pending'],
      [15, 'private', 'tool', 'completed'],
      [13, 'a_b_c', 'tool', 'completed'],
    ]) {
      row.run(at, JSON.stringify({ tool, type, state: { status, input: other } }));
    }
  } finally {
    db.close();
  }
  assert.deepEqual(openCodeEvidence(path, [key, other, 'mcp__a__b_c', 'mcp__a_b__c'], 10, 20), {
    status: 'invocation-observed',
    observed: [key],
    incomplete: false,
  });
  assert.equal(openCodeEvidence(path, [key], 21, 40).status, 'no-data');
  assert.equal(openCodeEvidence(path, [other], 10, 20).status, 'no-attributable-call');
});
test('missing and unreadable stores are distinguished', async (t) => {
  const dir = temp(t);
  assert.equal(openCodeEvidence(null, [key], 0, 100).status, 'no-data');
  const path = join(dir, 'broken.db');
  writeFileSync(path, 'invalid db');
  assert.equal(openCodeEvidence(path, [key], 0, 100).status, 'unreadable');
  assert.equal((await copilotEvidence(dir, [key], 0, 100)).status, 'no-data');
});
test('Copilot ignores nested copies, results, embedded names, unscoped and stale events', async (t) => {
  const root = temp(t);
  const dir = join(root, 'session');
  mkdirSync(join(dir, 'files'), { recursive: true });
  function entry(
    at: number,
    tool = 'mem_save',
    type = 'tool.execution_start',
    server: string | undefined = 'engram',
  ) {
    return JSON.stringify({
      timestamp: new Date(at).toISOString(),
      type,
      data: { mcpServerName: server, mcpToolName: tool, arguments: { toolName: other } },
    });
  }
  writeFileSync(join(dir, 'files', 'events.jsonl'), entry(15));
  const path = join(dir, 'events.jsonl');
  writeFileSync(
    path,
    [
      entry(9),
      entry(20),
      entry(10, 'mem_search'),
      entry(11, 'mem_save', 'tool.execution_complete'),
      entry(11, 'mem_save', 'tool.execution_start', 'other'),
      entry(15, 'mem_save_suffix'),
      '{}',
    ].join('\n'),
  );
  assert.deepEqual(await copilotEvidence(root, [key, other], 10, 20), {
    status: 'invocation-observed',
    observed: [key],
    incomplete: false,
  });
  writeFileSync(path, '{');
  assert.equal((await copilotEvidence(root, [key], 10, 20)).status, 'unreadable');
});
