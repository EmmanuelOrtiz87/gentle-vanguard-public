import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import {
  acceptsClient,
  clientAvailability,
  profileEnv,
  openSession,
  sessionArgs,
  measureMiniMax,
} from '../../src/tools/session-pairs.js';
import { run } from '../../src/core/run-command.js';

test('MiniMax requires empty workspace and suppresses private launcher diagnostics', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gv-mini-'));
  let launches = 0;
  const fail = () => {
    launches++;
    throw Error('private-url');
  };
  await assert.rejects(measureMiniMax(fail, dir), { message: 'MiniMax ACP probe failed' });
  writeFileSync(join(dir, 'project.txt'), '');
  await assert.rejects(measureMiniMax(fail, dir), { message: 'MiniMax ACP probe failed' });
  assert.equal(launches, 1);
});

test('MiniMax stops launching after a repeated session and only reports sanitized errors', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gv-mini-'));
  let launches = 0;
  const result = await measureMiniMax(() => {
    launches++;
    return run(
      process.execPath,
      [
        '-e',
        `
      require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
        const {id,method}=JSON.parse(line);
        console.log(JSON.stringify({id,result:method==='initialize'?{protocolVersion:1}:{sessionId:'private-id'}}))
      })
    `,
      ],
      { cwd: dir, windowsHide: true, stdio: 'pipe' },
    );
  }, dir);
  assert.equal(launches, 2);
  assert.equal(result.sessions, 0);
  assert.equal(result.errors, 10);
  assert.ok(!JSON.stringify(result).includes('private-id'));
});

const cwd = resolve('synthetic-root');
test('MiniMax distribution evidence is independent of executable and ACP readiness', () => {
  const root = mkdtempSync(join(tmpdir(), 'gv-mcode-'));
  const install = join(root, '.minimax-code');
  const prefix = join(root, 'npm');
  const env = { USERPROFILE: root, APPDATA: root, PATH: prefix };
  const inspect = () => clientAvailability(env)[1];
  const pkg = (dir: string) => {
    const folder = join(dir, 'node_modules', '@minimax-ai', 'code');
    mkdirSync(folder, { recursive: true });
    writeFileSync(
      join(folder, 'package.json'),
      JSON.stringify({ name: '@minimax-ai/code', bin: { mcode: 'cli.js' } }),
    );
    writeFileSync(join(folder, 'cli.js'), 'throw Error("never run")');
    return folder;
  };
  assert.deepEqual(inspect().distributions, { npm: 'absent', windows: 'absent' });
  const folder = pkg(prefix);
  mkdirSync(install);
  writeFileSync(join(install, 'mcode.cmd'), '@exit /b 1');
  writeFileSync(join(install, 'current'), '../../npm');
  assert.deepEqual(inspect().distributions, { npm: 'present', windows: 'incomplete' });
  writeFileSync(join(install, 'current'), '0.9.4-win32\r\n');
  pkg(join(install, 'releases', '0.9.4-win32'));
  assert.deepEqual(inspect().distributions, { npm: 'present', windows: 'present' });
  assert.equal(inspect().cli, 'not-found-on-path');
  assert.equal(inspect().session, 'not-tested');
  assert.ok(!JSON.stringify(inspect()).includes(root));
  // npm normalizes the registry entry, but the installed 0.9.4 archive keeps "./".
  for (const entry of ['./cli.js', '../cli.js', 'other/cli.js', './mcode-tools.js', 'CLI.JS']) {
    writeFileSync(
      join(folder, 'package.json'),
      JSON.stringify({ name: '@minimax-ai/code', bin: { mcode: entry } }),
    );
    assert.equal(inspect().distributions?.npm, entry === './cli.js' ? 'present' : 'incomplete');
  }
  writeFileSync(join(folder, 'package.json'), '{"name":"other","bin":{"mcode":"cli.js"}}');
  writeFileSync(join(install, 'mcode.cmd'), '');
  assert.deepEqual(inspect().distributions, { npm: 'incomplete', windows: 'incomplete' });
  writeFileSync(join(folder, 'package.json'), '{');
  assert.equal(inspect().distributions?.npm, 'incomplete');
});
test('MiniMax respects explicit prefixes and rejects ambiguous roots and helpers', () => {
  const root = mkdtempSync(join(tmpdir(), 'gv-mcode-prefix-'));
  const inspect = (dir: string) =>
    clientAvailability({ MCODE_INSTALL_DIR: dir, NPM_CONFIG_PREFIX: dir })[1].distributions;
  assert.deepEqual(inspect('relative'), { npm: 'inconclusive', windows: 'inconclusive' });
  writeFileSync(join(root, 'mcode-tools.exe'), 'helper');
  assert.deepEqual(inspect(root), { npm: 'absent', windows: 'incomplete' });
  writeFileSync(join(root, 'mcode.ps1'), 'throw "never run"');
  writeFileSync(join(root, 'current'), 'v1');
  const pkg = join(root, 'releases', 'v1', 'node_modules', '@minimax-ai', 'code');
  mkdirSync(pkg, { recursive: true });
  writeFileSync(join(pkg, 'package.json'), '{"name":"@minimax-ai/code","bin":{"mcode":"cli.js"}}');
  assert.equal(inspect(root)?.windows, 'incomplete');
  writeFileSync(join(pkg, 'cli.js'), 'throw Error()');
  assert.equal(inspect(root)?.windows, 'present');
  writeFileSync(join(root, 'current'), 'x'.repeat(257));
  assert.equal(inspect(root)?.windows, 'incomplete');
});
test('desktop installations and tool helpers cannot substitute for ACP clients', async () => {
  for (const [host, binary] of [
    ['antigravity', 'agy.exe'],
    ['minimax', 'mcode.exe'],
  ] as const) {
    assert.ok(acceptsClient(host, resolve(binary)));
    for (const invalid of [
      binary,
      resolve('Antigravity.exe'),
      resolve('MiniMax Code.exe'),
      resolve('mcode-tools.exe'),
      resolve('other.exe'),
      resolve(binary + '.cmd'),
    ])
      assert.equal(acceptsClient(host, invalid), false);
    assert.deepEqual(sessionArgs(host), ['acp']);
    const rpc = async (method: string, params: object) => {
      assert.equal(method, 'session/new');
      assert.deepEqual(params, { cwd, mcpServers: [] });
      return { sessionId: host };
    };
    const seen = new Set<string>();
    assert.equal(await openSession(host, cwd, rpc, seen), host);
    await assert.rejects(openSession(host, cwd, rpc, seen), /repeated/);
  }
  assert.equal(acceptsClient('constructor', resolve('constructor.exe')), false);
  assert.equal(acceptsClient('antigravity', resolve('mcode.exe')), false);
  assert.equal(acceptsClient('minimax', resolve('agy.exe')), false);
});
test('availability never infers session readiness or runs commands', () => {
  const rows = clientAvailability({ PATH: 'relative' });
  assert.deepEqual(
    rows.map((x) => [x.binary, x.cli, x.session]),
    [
      ['agy.exe', 'not-found-on-path', 'not-tested'],
      ['mcode.exe', 'not-found-on-path', 'not-tested'],
    ],
  );
});
test('OpenCode uses ACP with a private configuration and no inherited provider or plugin', () => {
  const env = profileEnv(
    cwd,
    {
      OPENCODE_CONFIG: 'active',
      OPENCODE_CONFIG_CONTENT: 'active',
      XDG_CONFIG_HOME: 'active',
      OPENCODE_API_KEY: 'active',
    },
    'opencode',
  );
  assert.deepEqual(sessionArgs('opencode'), ['acp', '--pure']);
  assert.equal(env.NO_PROXY, '127.0.0.1,localhost,::1');
  assert.equal(env.HTTP_PROXY, 'http://127.0.0.1:1');
  assert.equal(env.HTTPS_PROXY, 'http://127.0.0.1:1');
  for (const other of ['codex', 'copilot'] as const)
    assert.equal(profileEnv(cwd, { NO_PROXY: '*' }, other).NO_PROXY, undefined);
  assert.equal(env.OPENCODE_CONFIG, resolve(cwd, 'opencode.json'));
  assert.equal(env.XDG_CONFIG_HOME, cwd);
  assert.equal(env.OPENCODE_CONFIG_CONTENT, undefined);
  assert.equal(env.OPENCODE_API_KEY, undefined);
  assert.equal(env.OPENCODE_DISABLE_MODELS_FETCH, '1');
  assert.equal(env.OPENCODE_DISABLE_DEFAULT_PLUGINS, '1');
  assert.equal(env.OPENCODE_DISABLE_PROJECT_CONFIG, '1');
  assert.equal(env.OPENCODE_DISABLE_AUTOUPDATE, '1');
  assert.equal(profileEnv(cwd, {}).OPENCODE_CONFIG, undefined);
  assert.equal(sessionArgs('copilot')[0], '--acp');
  assert.equal(sessionArgs('codex')[0], 'app-server');
});
test('OpenCode requests distinct empty sessions without MCP servers', async () => {
  const seen = new Set<string>();
  const rpc = async (method: string, params: object) => {
    assert.equal(method, 'session/new');
    assert.deepEqual(params, { cwd, mcpServers: [] });
    return { sessionId: 'one' };
  };
  assert.equal(await openSession('opencode', cwd, rpc, seen), 'opencode');
  await assert.rejects(openSession('opencode', cwd, rpc, seen), /repeated/);
});
const thread = { id: 'ephemeral-id', cwd, ephemeral: true };
const reply = { thread, approvalPolicy: 'never', sandbox: { type: 'readOnly' } };
test('isolated environment drops provider tokens, profile locations and inherited hooks', () => {
  const env = profileEnv(cwd, {
    GH_TOKEN: 'dummy',
    USERPROFILE: 'other',
    Path: 'secret',
    NODE_OPTIONS: '--require=other',
    CODEX_HOME: 'other',
  });
  for (const key of ['GH_TOKEN', 'Path', 'NODE_OPTIONS']) assert.equal(env[key], undefined);
  for (const key of [
    'CODEX_HOME',
    'COPILOT_HOME',
    'USERPROFILE',
    'HOME',
    'APPDATA',
    'GH_CONFIG_DIR',
  ])
    assert.equal(env[key], cwd);
  assert.equal(env.HTTPS_PROXY, 'http://127.0.0.1:1');
});
test('Codex starts a read-only ephemeral thread without a model turn', async () => {
  const seen = new Set<string>();
  const rpc = async (method: string, params: object) => {
    assert.equal(method, 'thread/start');
    assert.deepEqual(params, {
      cwd,
      approvalPolicy: 'never',
      sandbox: 'read-only',
      ephemeral: true,
      config: { mcp_servers: {} },
    });
    return reply;
  };
  assert.equal(await openSession('codex', cwd, rpc, seen), 'codex');
  await assert.rejects(openSession('codex', cwd, rpc, seen), /repeated/);
});
test('Codex rejects a different workspace, persistent session, or writable sandbox', async () => {
  for (const invalid of [
    { ...reply, thread: { ...thread, cwd: resolve('other') } },
    { ...reply, thread: { ...thread, ephemeral: false } },
    { ...reply, sandbox: { type: 'workspaceWrite' } },
    { ...reply, approvalPolicy: 'on-request' },
  ]) {
    await assert.rejects(
      openSession('codex', cwd, async () => invalid, new Set()),
      /settings/,
    );
  }
});
test('ACP requires distinct session IDs and does not supply MCP servers', async () => {
  const seen = new Set<string>();
  const rpc = async (method: string, params: object) => {
    assert.equal(method, 'session/new');
    assert.deepEqual(params, { cwd, mcpServers: [] });
    return { sessionId: 'acp-1' };
  };
  assert.equal(await openSession('copilot', cwd, rpc, seen), 'copilot');
  await assert.rejects(openSession('copilot', cwd, rpc, seen), /repeated/);
  await assert.rejects(
    openSession('copilot', cwd, async () => ({ sessionId: '  ' }), seen),
    /Missing/,
  );
  await assert.rejects(
    openSession(
      'copilot',
      cwd,
      async () => {
        throw Error('Authentication required');
      },
      seen,
    ),
    /Authentication/,
  );
});
