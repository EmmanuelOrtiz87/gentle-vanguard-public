/** Explicit Windows smoke. Never run a command supplied by a plugin or workspace. */
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import {
  getDefaultEnvironment,
  StdioClientTransport,
} from '@modelcontextprotocol/sdk/client/stdio.js';
import { readJsonOrNull } from '../core/json-io.js';

const dart = 'dart-mcp-server';
const notebook = 'dak-notebook';
const connector = 'dak-data-agent-kit';
const kit = 'data-agent-kit-plugin';
// Binaries reviewed for these specific releases. Updates require requalification.
const profiles = {
  [dart]: {
    plugin: 'flutter',
    version: '1.0.8',
    required: ['roots', 'analyze_files'],
    sha: 'd1d2e7dc735cc1dd572f8e94ec5160bd3111f6b893301fe04d9433aa15c5ea26',
    spec: { command: 'dart', args: ['mcp-server'], env: { AGENT_PLUGIN: 'agy' } },
  },
  [notebook]: {
    plugin: kit,
    version: '1.4.0',
    required: ['read_cell'],
    sha: '085ec7e38c68fbe87110671d56f9323225ae4d60ba9e1a202b7c3b84c8fa2690',
    spec: { command: 'node', type: 'stdio', args: ['mcp/dist/notebook-mcp.js'] },
  },
  [connector]: {
    plugin: kit,
    version: '1.4.0',
    required: ['get_active_gcp_connection'],
    sha: '11b77459fb958040f1ac65d9683cc9cbf62b92fd151ff3061055869e4cf64611',
    spec: { command: 'node', type: 'stdio', args: ['mcp/dist/dak-mcp.js'] },
  },
} as const;
type Server = keyof typeof profiles;
type Plugin = {
  enabled?: boolean;
  disabledForReview?: boolean;
  installedFrom?: { marketplace?: string; version?: string };
};
type Call = (name: string, args: Record<string, unknown>) => Promise<string>;

export function matchesProfile(
  server: Server,
  state: Plugin | undefined,
  spec: unknown,
  hash: string,
) {
  const p = profiles[server];
  return (
    state?.installedFrom?.marketplace === 'antigravity-plugins-official' &&
    state.installedFrom.version === p.version &&
    state.enabled !== false &&
    !state.disabledForReview &&
    isDeepStrictEqual(spec, p.spec) &&
    hash === p.sha
  );
}

export async function verifyFixture(
  server: typeof dart | typeof notebook,
  dir: string,
  call: Call,
) {
  const marker = 'gvMissing' + randomUUID().replaceAll('-', '');
  if (server === dart) {
    writeFileSync(
      join(dir, 'pubspec.yaml'),
      'name: gv_local_probe\nenvironment:\n  sdk: ^3.0.0\n',
      { flag: 'wx' },
    );
    writeFileSync(join(dir, 'check.dart'), 'void main() { print(' + marker + '); }\n', {
      flag: 'wx',
    });
    const root = pathToFileURL(dir).href;
    await call('roots', { command: 'add', uris: [root] });
    const output = await call('analyze_files', { roots: [{ root }], applyFixes: false });
    return (
      output.includes(marker) &&
      output.includes('undefined_identifier') &&
      output.includes('check.dart')
    );
  }
  const path = join(dir, 'sample.ipynb');
  writeFileSync(
    path,
    JSON.stringify({
      nbformat: 4,
      nbformat_minor: 5,
      metadata: {},
      cells: [{ cell_type: 'markdown', id: 'probe', metadata: {}, source: [marker] }],
    }),
    { flag: 'wx' },
  );
  return (await call('read_cell', { path, index: 0 })).includes(marker);
}

async function check(server: Server, home: string, states: Record<string, Plugin>) {
  const p = profiles[server];
  const cwd = join(home, '.gemini/config/plugins', p.plugin);
  const config = readJsonOrNull<{ mcpServers?: Record<string, unknown> }>(
    join(cwd, 'mcp_config.json'),
  );
  const file =
    server === dart
      ? join(home, 'AppData/Local/Programs/GV-Tools/dart-3.14.4/dart-sdk/bin/dart.exe')
      : join(cwd, p.spec.args[0]);
  const state = states[p.plugin];
  if (
    !existsSync(file) ||
    !matchesProfile(
      server,
      state,
      config?.mcpServers?.[server],
      createHash('sha256').update(readFileSync(file)).digest('hex'),
    )
  ) {
    return { server, status: 'unverified' };
  }
  const client = new Client({ name: 'gv-antigravity-local', version: '1' });
  const dir = mkdtempSync(join(tmpdir(), 'gv-agy-'));
  try {
    const options = { timeout: 20000 };
    const transport = new StdioClientTransport({
      command: server === dart ? file : process.execPath,
      args: server === dart ? ['mcp-server'] : [file],
      cwd: server === dart ? dir : cwd,
      env: {
        ...getDefaultEnvironment(),
        DO_NOT_TRACK: '1',
        DART_SUPPRESS_ANALYTICS: 'true',
        AGENT_PLUGIN: 'agy',
        CLOUDSDK_CORE_DISABLE_USAGE_REPORTING: 'true',
        CLOUDSDK_COMPONENT_MANAGER_DISABLE_UPDATE_CHECK: 'true',
      },
      stderr: 'ignore',
    });
    await client.connect(transport, options);
    const { tools } = await client.listTools({}, options);
    const evidence = { server, toolCount: tools.length };
    if (!p.required.every((name) => tools.some((t) => t.name === name)))
      return { ...evidence, status: 'missing-tool' };
    if (server === connector) return { ...evidence, status: 'listed-only' };
    const ok = await verifyFixture(server, dir, async (name, args) => {
      const response = await client.callTool({ name, arguments: args }, undefined, options);
      if (response.isError || !Array.isArray(response.content)) throw new Error('Tool call failed');
      return response.content
        .filter((c) => c.type === 'text')
        .map((c) => c.text)
        .join('\n');
    });
    return { ...evidence, status: ok ? 'verified' : 'fixture-mismatch' };
  } finally {
    try {
      await client.close();
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
    }
  }
}

export async function probeAntigravityLocal() {
  if (process.platform !== 'win32') return { status: 'unsupported-platform' };
  const home = homedir();
  const states =
    readJsonOrNull<{ plugins?: Record<string, Plugin> }>(join(home, '.gemini/config/config.json'))
      ?.plugins ?? {};
  const checks = [];
  for (const server of [dart, notebook, connector] as const) {
    try {
      checks.push(await check(server, home, states));
    } catch {
      // Do not persist raw errors from third-party servers.
      checks.push({ server, status: 'inconclusive' });
    }
  }
  const config = process.env.CLOUDSDK_CONFIG || join(home, 'AppData/Roaming/gcloud');
  return {
    checks,
    cloud: {
      status: 'not-probed',
      adcFilePresent: existsSync(
        process.env.GOOGLE_APPLICATION_CREDENTIALS ||
          join(config, 'application_default_credentials.json'),
      ),
    },
  };
}
