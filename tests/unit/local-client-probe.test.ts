import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  antigravityPrerequisites,
  probeLocalClient,
} from '../../src/integrations/local-client-probe.js';
import type { RunSyncResult } from '../../src/core/run-command.js';

const success: RunSyncResult = {
  status: 0,
  stdout: 'Usage: codex [OPTIONS]\n--help --version\nPRIVATE_MARKER',
  stderr: '',
  error: null,
  signal: null,
};

test('Antigravity checks installed plugin prerequisites without loading plugins or credentials', (t) => {
  const base = mkdtempSync(join(tmpdir(), 'gv-plugin-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const env = { USERPROFILE: base, Path: base };
  assert.deepEqual(antigravityPrerequisites(env), []);
  for (const name of ['flutter', 'data-agent-kit-plugin']) {
    const dir = join(base, '.gemini/config/plugins', name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'plugin.json'), JSON.stringify({ version: '1.1.0', token: 'private' }));
  }
  writeFileSync(join(base, 'node.exe'), 'fixture');
  assert.deepEqual(antigravityPrerequisites(env), [
    { plugin: 'flutter', version: '1.1.0', missingFromPath: ['dart'] },
    { plugin: 'data-agent-kit-plugin', version: '1.1.0', missingFromPath: ['gcloud'] },
  ]);
  for (const cmd of ['dart.exe', 'gcloud.cmd']) writeFileSync(join(base, cmd), 'fixture');
  assert.ok(antigravityPrerequisites(env).every((p) => p.missingFromPath.length === 0));
  writeFileSync(
    join(base, '.gemini/config/config.json'),
    JSON.stringify({
      plugins: {
        flutter: { enabled: false },
        'data-agent-kit-plugin': { enabled: false, disabledForReview: true },
      },
    }),
  );
  assert.deepEqual(
    antigravityPrerequisites(env).map((p) => p.blocked),
    ['disabled', 'permission-review'],
  );
});

test('a local probe runs only help and never stores the output', () => {
  const result = probeLocalClient('Codex', (cmd, args, options) => {
    assert.equal(cmd, 'codex');
    assert.deepEqual(args, ['--help']);
    assert.equal(options?.timeout, 12000);
    return success;
  });
  assert.equal(result.status, 'help-confirmed');
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE_MARKER/);
  assert.equal(probeLocalClient('OpenCode', () => success).status, 'unrecognized-output');
  assert.equal(probeLocalClient('Codex', () => ({ ...success, status: 1 })).status, 'failed');
  assert.equal(
    probeLocalClient('Codex', () => ({
      ...success,
      error: Object.assign(new Error(), { code: 'ETIMEDOUT' }),
    })).status,
    'timeout',
  );
});

test('OpenCode may print its help on stderr', () => {
  const result = probeLocalClient('OpenCode', () => ({
    ...success,
    stdout: '',
    stderr: '  opencode mcp   manage MCP\n--help --version',
  }));
  assert.equal(result.status, 'help-confirmed');
});

test('desktop presence never launches a process or implies execution', (t) => {
  const base = mkdtempSync(join(tmpdir(), 'gv-host-test-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const probe = (name: string) =>
    probeLocalClient(name, () => assert.fail('must not launch'), { ProgramFiles: base }, 'win32');
  assert.equal(probe('Antigravity').status, 'not-found-in-standard-paths');
  mkdirSync(join(base, 'Antigravity'));
  writeFileSync(join(base, 'Antigravity', 'Antigravity.exe'), 'fixture');
  assert.equal(probe('Antigravity').status, 'file-present');
  assert.equal(probe('unknown').status, 'not-probed');
});
