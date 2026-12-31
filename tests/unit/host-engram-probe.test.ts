import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { probeHostEngram, safeLaunch } from '../../src/integrations/host-engram-probe.js';

test('Engram replay rejects other binaries, overrides and disabled servers', () => {
  const command = join(tmpdir(), 'bin', 'engram.exe');
  const args = ['mcp', '--tools=agent'];
  for (const extra of [
    { enabled: false },
    { configured: false },
    { disabled: true },
    { env: { SECRET: 'hidden' } },
    { type: 'remote' },
    { args: [...args, '--project=other'] },
    { command: join(tmpdir(), 'unknown', 'engram.exe') },
    { command: 'engram' },
    { command: [command, ...args] },
  ]) {
    assert.equal(
      safeLaunch({ command, args, ...extra }, command, join(tmpdir(), 'unexpected')),
      null,
    );
  }
  assert.deepEqual(safeLaunch({ command: [command, ...args] }, command, undefined), {
    command,
    args,
  });
});

test('Host reports preserve scopes, isolate parse errors and reuse both successful and failed launches', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'gv-host-engram-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  function put(path: string, content: string) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
  }
  const bin = join(root, 'bin', process.platform === 'win32' ? 'engram.exe' : 'engram');
  put(bin, '');
  put(
    join(root, '.codex/config.toml'),
    '[mcp_servers.engram]\ncommand = ' + JSON.stringify(bin) + '\nargs=["mcp","--tools=agent"]',
  );
  put(join(root, '.minimax/mcp.json'), '{');
  const make = (project: boolean) => ({
    command: 'engram',
    args: ['mcp', '--tools=agent', ...(project ? ['--project=gentle-vanguard'] : [])],
  });
  put(
    join(root, '.config/opencode/opencode.json'),
    JSON.stringify({ mcp: { servers: { engram: make(false) } } }),
  );
  for (const file of ['.vscode/mcp.json', 'Code/User/mcp.json']) {
    put(join(root, file), JSON.stringify({ servers: { engram: make(true) } }));
  }
  let calls = 0;
  const result = await probeHostEngram(root, root, root, bin, async (_, launch) => {
    calls++;
    assert.equal(launch?.command, bin);
    const ok = launch.args.length === 2;
    return {
      status: ok ? 'PASS' : 'FAIL',
      project: 'gentle-vanguard',
      listProjectsOk: ok,
      toolCount: 23,
      requiredTools: [],
      missingTools: [],
      error: 'private stderr',
    };
  });
  assert.equal(calls, 2);
  assert.equal(result.distinctLaunches, 2);
  assert.equal(result.checks.filter((c) => c.status === 'PASS').length, 2);
  assert.deepEqual(
    result.checks.filter((c) => c.status === 'FAIL').map((c) => c.scope),
    ['workspace', 'user'],
  );
  assert.equal(result.checks.find((c) => c.tool === 'MiniMax Code')?.status, 'invalid-config');
  assert.equal(result.checks.find((c) => c.tool === 'Antigravity')?.status, 'missing');
  assert.doesNotMatch(JSON.stringify(result), /private stderr|engram\.exe|gv-host-engram/);
});
