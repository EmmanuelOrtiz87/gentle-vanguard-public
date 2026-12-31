import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as mcp from '../../src/tools/mcp-lifecycle.js';
import * as review from '../../src/rdd/rdd-4r-review.js';
import * as maturity from '../../src/monitor/module-maturity.js';
import { parseDelegationResult } from '../../src/orchestration/intelligent-delegator.js';

test('only the last complete delegation receipt determines the declared result', () => {
  const marker = '=== Delegation Result ===\r\n';
  for (const invalid of ['{}', marker + '[]', marker + '{', marker + 'null'])
    assert.equal(parseDelegationResult(invalid), null);
  assert.deepEqual(
    parseDelegationResult(
      marker + '{"success":true}\n' + marker + '{"success":false,"llmCalled":false}',
    ),
    { success: false, llmCalled: false },
  );
});

test('tool routing with synthetic host files', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'gv-routing-'));
  const cwd = process.cwd();
  const original = process.env.GENTLE_VANGUARD_BASE_DIR;
  t.after(() => {
    process.chdir(cwd);
    if (original === undefined) delete process.env.GENTLE_VANGUARD_BASE_DIR;
    else process.env.GENTLE_VANGUARD_BASE_DIR = original;
    rmSync(root, { recursive: true, force: true });
  });
  process.chdir(root);
  process.env.GENTLE_VANGUARD_BASE_DIR = root;
  mkdirSync('config');
  await t.test('critical review results preserve source coordinates and prevent approval', () => {
    const sample = 'export const query = 1;\nconst password = "sample";';
    writeFileSync('example.ts', sample);
    writeFileSync('example.md', sample);
    const result = review.generateReview4R(
      'sample',
      ['example.ts', 'example.md', 'absent.ts'],
      'fixture',
    );
    assert.equal(result.approved, false);
    assert.deepEqual(
      result.riskFindings.map((f) => [f.file, f.line]),
      [['example.ts', 2]],
    );
    assert.match(review.formatReview4R(result), /CHANGES REQUIRED/);
    writeFileSync('example.ts', 'export const count = 1;');
    assert.equal(review.generateReview4R('sample', ['example.ts'], 'fixture').approved, true);
  });
  await t.test(
    'optional modules require declared approval and deprecated modules stay blocked',
    () => {
      const configPath = join(root, 'modules.json');
      const options = { configPath, root };
      assert.throws(() => maturity.loadModuleConfig(options), /not found/);
      const modules = ['core', 'optional', 'deprecated'].map((category) => ({
        id: category,
        category,
        activated: false,
        optIn: true,
        activationCriteria: [
          { check: 'owner-signoff', required: true },
          { check: 'documentation', required: false },
        ],
      }));
      writeFileSync(configPath, JSON.stringify({ modules }));
      assert.equal(maturity.evaluateGate('absent', options).gate, 'blocked');
      assert.equal(maturity.evaluateGate('core', options).gate, 'open');
      assert.deepEqual(maturity.evaluateGate('optional', options).missingRequired, [
        'owner-signoff',
      ]);
      assert.equal(
        maturity.evaluateGate('optional', { ...options, ownerSignoff: true }).gate,
        'open',
      );
      assert.equal(
        maturity.evaluateGate('deprecated', { ...options, ownerSignoff: true }).gate,
        'blocked',
      );
    },
  );
  await t.test('MCP reconciles a missing required server on a simulated surface', () => {
    const surface: mcp.Surface = {
      id: 'sample',
      label: 'sample',
      path: join(root, 'sample.json'),
      owner: 'stack',
      format: 'mcpServers',
      supportsEnabledFlag: false,
      writable: true,
    };
    const spec = { command: 'node', args: ['fixture.js'] };
    writeFileSync(surface.path, JSON.stringify({ mcpServers: {} }));
    writeFileSync(
      'config/mcp-lifecycle-policy.json',
      JSON.stringify({
        servers: { fixture: { activation: 'always-on', role: 'sample', criticality: 'core' } },
      }),
    );
    writeFileSync(
      'config/mcp-registry.json',
      JSON.stringify({ servers: [{ name: 'fixture', type: 'builtin', autoStart: true, ...spec }] }),
    );
    const census = () =>
      mcp.buildCensus(root, root, 1, { surfaces: [surface], includeUsage: false });
    assert.equal(mcp.signatureOf({ ...spec, command: 'node.exe' }), mcp.signatureOf(spec));
    assert.equal(mcp.expectedActivation(undefined, surface.id), 'on-demand');
    assert.equal(mcp.canonicalEntry('alias', mcp.loadRegistry(root), ['fixture'])?.type, 'stdio');
    assert.ok(census().drift.some((d) => d.server === 'fixture'));
    assert.ok(mcp.installEntry(surface, 'fixture', spec, 'before'));
    assert.deepEqual(
      mcp.readSurface(surface).entries.map((e) => e.name),
      ['fixture'],
    );
    assert.equal(census().drift.filter((d) => d.server === 'fixture').length, 0);
    assert.ok(mcp.removeEntry(surface, 'fixture', ['fixture'], 'after', false));
    assert.deepEqual(mcp.readSurface(surface).entries, []);
  });
  await t.test('complexity escalates one level unless explicitly disabled', async () => {
    const chat = await import('../../src/orchestration/chat-level-enforcer.js');
    const task = 'REFACTOR the selected component';
    assert.equal(chat.selectLevelForTask(task), 'chat-balanced');
    assert.equal(chat.selectLevelForTask('status'), 'chat-compact');
    assert.equal(chat.enforceChatLevel('  ').originalTokens, 0);
    assert.equal(chat.enforceChatLevel(task).level, 'chat-balanced');
    assert.equal(chat.enforceChatLevel(task, 'chat-balanced').level, 'chat-detailed');
    assert.equal(
      chat.enforceChatLevel(task, 'chat-compact', { autoEscalate: false }).level,
      'chat-compact',
    );
    assert.equal(chat.getStatus().currentLevel, 'chat-compact');
    assert.equal(
      chat.selectProfileForLevel('chat-detailed'),
      chat.getChatLevelConfig('chat-detailed').defaultProfile,
    );
  });
});
