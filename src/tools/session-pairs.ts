/** Local process benchmark. No prompts, model requests or project tools. */
import { once } from 'node:events';
import {
  lstatSync,
  readdirSync,
  readFileSync,
  mkdtempSync,
  statfsSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { readJsonOrNull } from '../core/json-io.js';
import { tmpdir } from 'node:os';
import { basename, delimiter, isAbsolute, join, relative, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { run } from '../core/run-command.js';
import { probeLocalClient } from '../integrations/local-client-probe.js';
import { measurePairs } from './mcp-catalog-pairs.js';

const clients = {
  codex: 'codex.exe',
  copilot: 'copilot.exe',
  opencode: 'opencode.exe',
  antigravity: 'agy.exe',
  minimax: 'mcode.exe',
} as const;
type Host = keyof typeof clients;

export function acceptsClient(host: string, exe: string): host is Host {
  return (
    Object.hasOwn(clients, host) &&
    isAbsolute(exe) &&
    basename(exe).toLowerCase() === clients[host as Host]
  );
}

type Evidence = 'absent' | 'present' | 'incomplete' | 'inconclusive';

// Inspect only known local installation layouts. Never resolve a command from a manifest.
function distribution(root: string | undefined, launcher: boolean): Evidence {
  if (!root || !isAbsolute(root) || /^[/\\]{2}/.test(root)) return 'inconclusive';
  const info = (path: string) => lstatSync(path, { throwIfNoEntry: false });
  const file = (path: string, limit = Infinity) => {
    const entry = info(path);
    return entry?.isFile() && entry.size > 0 && entry.size <= limit;
  };
  try {
    let dir = root;
    const base = info(dir);
    if (!base) return 'absent';
    if (!base.isDirectory()) return 'inconclusive';
    const segments = ['node_modules', '@minimax-ai', 'code'];
    if (launcher) {
      const pointer = join(dir, 'current');
      if (!file(pointer, 256) || !(file(join(dir, 'mcode.cmd')) || file(join(dir, 'mcode.ps1'))))
        return 'incomplete';
      const release = readFileSync(pointer, 'utf8').trim();
      if (!/^[0-9A-Za-z][0-9A-Za-z._-]*$/.test(release) || release.endsWith('.'))
        return 'incomplete';
      segments.unshift('releases', release);
    }
    for (const segment of segments) {
      dir = join(dir, segment);
      const entry = info(dir);
      if (!entry) return launcher ? 'incomplete' : 'absent';
      if (!entry.isDirectory()) return 'inconclusive';
    }
    const manifest = join(dir, 'package.json');
    if (!file(manifest, 1024 * 1024) || !file(join(dir, 'cli.js'))) return 'incomplete';
    const pkg = readJsonOrNull<{ name?: string; bin?: { mcode?: string } }>(manifest);
    const entry = pkg?.bin?.mcode;
    return pkg?.name === '@minimax-ai/code' && (entry === 'cli.js' || entry === './cli.js')
      ? 'present'
      : 'incomplete';
  } catch {
    return 'inconclusive';
  }
}

/** File presence cannot establish a successful ACP handshake or login. */
export function clientAvailability(env: NodeJS.ProcessEnv = process.env) {
  const folders = (env.PATH ?? env.Path ?? '').split(delimiter).filter(isAbsolute);
  return (['antigravity', 'minimax'] as const).map((host) => {
    const tool = host === 'minimax' ? 'MiniMax Code' : 'Antigravity';
    const desktop = probeLocalClient(
      tool,
      () => {
        throw Error('Unexpected process');
      },
      env,
    ).status;
    const binary = clients[host];
    let cli = 'not-found-on-path';
    for (const dir of folders) {
      try {
        const file = statSync(join(dir, binary), { throwIfNoEntry: false });
        if (file?.isFile() && file.size > 0) {
          cli = 'file-present';
          break;
        }
      } catch {
        cli = 'inconclusive';
      }
    }
    const row = { host, desktop, binary, cli, session: 'not-tested' };
    if (host !== 'minimax') return row;
    const prefix =
      env.npm_config_prefix || env.NPM_CONFIG_PREFIX || (env.APPDATA && join(env.APPDATA, 'npm'));
    const install =
      env.MCODE_INSTALL_DIR || (env.USERPROFILE && join(env.USERPROFILE, '.minimax-code'));
    return {
      ...row,
      distributions: { npm: distribution(prefix, false), windows: distribution(install, true) },
    };
  });
}
type Rpc = (method: string, params: object) => Promise<Record<string, unknown>>;

export function profileEnv(cwd: string, parent: NodeJS.ProcessEnv, host?: Host): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of Object.keys(parent)) {
    env[key] =
      /^(SYSTEMROOT|WINDIR|COMSPEC|PATHEXT|SYSTEMDRIVE|OS|NUMBER_OF_PROCESSORS|PROCESSOR_ARCHITECTURE)$/i.test(
        key,
      )
        ? parent[key]
        : undefined;
  }
  const proxy = 'http://127.0.0.1:1';
  if (host === 'opencode')
    Object.assign(env, {
      XDG_CONFIG_HOME: cwd,
      XDG_DATA_HOME: cwd,
      XDG_CACHE_HOME: cwd,
      XDG_STATE_HOME: cwd,
      // ACP connects back to its own HTTP listener. Keep the proxy for external hosts.
      NO_PROXY: '127.0.0.1,localhost,::1',
      OPENCODE_CONFIG: join(cwd, 'opencode.json'),
      OPENCODE_DISABLE_AUTOUPDATE: '1',
      OPENCODE_DISABLE_MODELS_FETCH: '1',
      OPENCODE_DISABLE_DEFAULT_PLUGINS: '1',
      OPENCODE_DISABLE_PROJECT_CONFIG: '1',
      OPENCODE_DISABLE_CLAUDE_CODE: '1',
      OPENCODE_DISABLE_EXTERNAL_SKILLS: '1',
      OPENCODE_DISABLE_LSP_DOWNLOAD: '1',
    });
  return Object.assign(env, {
    PATH: join(parent.SystemRoot ?? parent.SYSTEMROOT ?? 'C:\\Windows', 'System32'),
    TEMP: cwd,
    TMP: cwd,
    HOME: cwd,
    USERPROFILE: cwd,
    APPDATA: cwd,
    LOCALAPPDATA: cwd,
    COPILOT_HOME: cwd,
    CODEX_HOME: cwd,
    GH_CONFIG_DIR: cwd,
    HTTP_PROXY: proxy,
    HTTPS_PROXY: proxy,
    ALL_PROXY: proxy,
    OTEL_SDK_DISABLED: 'true',
  });
}

export async function openSession(host: Host, cwd: string, rpc: Rpc, seen: Set<string>) {
  let id: unknown;
  if (host === 'codex') {
    const result = await rpc('thread/start', {
      cwd,
      approvalPolicy: 'never',
      sandbox: 'read-only',
      ephemeral: true,
      config: { mcp_servers: {} },
    });
    const thread = result.thread as Record<string, unknown> | undefined;
    if (
      !thread ||
      thread.ephemeral !== true ||
      typeof thread.cwd !== 'string' ||
      !isAbsolute(thread.cwd) ||
      relative(cwd, thread.cwd) !== '' ||
      (result.sandbox as { type?: string } | undefined)?.type !== 'readOnly' ||
      result.approvalPolicy !== 'never'
    )
      throw Error('Unexpected thread settings');
    id = thread.id;
  } else {
    const result = await rpc('session/new', { cwd, mcpServers: [] });
    id = result.sessionId;
  }
  if (typeof id !== 'string' || !id.trim() || seen.has(id))
    throw Error('Missing or repeated session');
  seen.add(id);
  return host;
}

export function sessionArgs(host: Host) {
  if (host === 'opencode') return ['acp', '--pure'];
  if (host === 'antigravity' || host === 'minimax') return ['acp'];
  if (host === 'codex') return ['app-server', '--listen', 'stdio://'];
  return [
    '--acp',
    '--disable-client-telemetry',
    '--no-auto-update',
    '--disable-builtin-mcps',
    '--no-custom-instructions',
    '--no-ask-user',
    '--no-bash-env',
  ];
}

async function capture(
  host: Host,
  exe: string,
  count: number,
  seen: Set<string>,
  profile: string,
  cwd: string,
) {
  const disk = statfsSync(profile);
  if (disk.bavail * disk.bsize < 1024 ** 3) throw Error('Less than 1 GiB free');
  const child = run(exe, sessionArgs(host), {
    cwd,
    env: profileEnv(profile, process.env, host),
    windowsHide: true,
    stdio: 'pipe',
  });
  return captureStarted(host, child, count, seen, cwd);
}

/** The caller owns package verification and explicit profile consent. Never discover credentials. */
export async function measureMiniMax(launch: () => ReturnType<typeof run>, cwd: string) {
  const seen = new Set<string>();
  let stopped = false;
  const sample = async (count: number) => {
    try {
      if (stopped) throw Error('Probe stopped');
      const disk = statfsSync(cwd);
      if (
        disk.bavail * disk.bsize < 1024 ** 3 ||
        !isAbsolute(cwd) ||
        !lstatSync(cwd).isDirectory() ||
        readdirSync(cwd).length
      )
        throw Error('Expected empty working directory');
      return await captureStarted('minimax', launch(), count, seen, cwd);
    } catch {
      stopped = true;
      // CLI diagnostics may contain account identifiers, login links or paths.
      throw Error('MiniMax ACP probe failed');
    }
  };
  await sample(1);
  const result = await measurePairs(sample);
  return { host: 'minimax', warmup: 1, sessions: seen.size - 1, ...result };
}

async function captureStarted(
  host: Host,
  child: ReturnType<typeof run>,
  count: number,
  seen: Set<string>,
  cwd: string,
) {
  const codex = host === 'codex';
  const closed = once(child, 'close');
  const timer = setTimeout(() => child.kill(), 30000);
  child.stderr!.resume();
  const lines = createInterface({ input: child.stdout! })[Symbol.asyncIterator]();
  const send = (data: object) =>
    child.stdin!.write(JSON.stringify(codex ? data : { jsonrpc: '2.0', ...data }) + '\n');
  let seq = 0;
  const rpc: Rpc = async (method, params) => {
    const id = ++seq;
    send({ id, method, params });
    for (;;) {
      const line = await lines.next();
      if (line.done) throw Error('Closed during ' + method);
      const response = JSON.parse(line.value);
      if (response.method && response.id !== undefined) throw Error('Unexpected server request');
      if (response.id !== id) continue;
      if (response.error) throw Error(method + ' RPC error ' + Number(response.error.code));
      if (!response.result) throw Error('Missing RPC result');
      return response.result;
    }
  };
  const rows = [];
  try {
    const clientInfo = { name: 'gv_local_check', version: '1.0.0' };
    const hello = await rpc(
      'initialize',
      codex
        ? { clientInfo, capabilities: {} }
        : { protocolVersion: 1, clientInfo, clientCapabilities: {} },
    );
    if (!child.pid || (codex ? !hello.userAgent : hello.protocolVersion !== 1))
      throw Error('Initialization failed');
    if (codex) send({ method: 'initialized' });
    for (let i = 0; i < count; i++) {
      const start = performance.now();
      const name = await openSession(host, cwd, rpc, seen);
      rows.push({ pid: child.pid, tools: [name], listMs: performance.now() - start });
    }
  } finally {
    child.stdin!.end();
    const [code] = await closed.finally(() => clearTimeout(timer));
    if (code !== 0) throw Error('Client exit ' + code);
  }
  return rows;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [host, exe, mode] = process.argv.slice(2);
  if (host === '--availability' && process.argv.length === 3 && process.platform === 'win32') {
    console.log(JSON.stringify(clientAvailability()));
  } else {
    if (
      process.platform !== 'win32' ||
      !exe ||
      !acceptsClient(host, exe) ||
      !['pilot', 'pairs'].includes(mode)
    )
      throw Error(
        'Expected --availability or supported client, absolute Windows executable and pilot|pairs',
      );
    const seen = new Set<string>();
    const profile = mkdtempSync(join(tmpdir(), 'gv-profile-'));
    const cwd = mkdtempSync(join(tmpdir(), 'gv-empty-'));
    if (host === 'opencode')
      writeFileSync(
        join(profile, 'opencode.json'),
        JSON.stringify({
          autoupdate: false,
          share: 'disabled',
          plugin: [],
          mcp: {},
          permission: 'deny',
        }),
        { flag: 'wx' },
      );
    if (host === 'codex')
      writeFileSync(
        join(profile, 'config.toml'),
        'check_for_update_on_startup = false\napproval_policy = "never"\nsandbox_mode = "read-only"\n[analytics]\nenabled = false\n',
      );
    const sample = (n: number) => capture(host, exe, n, seen, profile, cwd);
    if (mode === 'pilot') console.log(JSON.stringify(await sample(2)));
    else {
      // Prime the same temporary runtime for both sides, outside the timed region.
      await sample(1);
      const { samples, errors, deltaMs } = await measurePairs(sample);
      console.log(
        JSON.stringify({ host, sessions: seen.size - 1, warmup: 1, samples, errors, deltaMs }),
      );
      if (errors || seen.size !== 21) process.exitCode = 1;
    }
  }
}
