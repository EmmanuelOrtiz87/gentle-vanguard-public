/** Replays safe local transports only. No host is launched or certified by this probe. */
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join, isAbsolute, normalize } from 'node:path';
import { parse } from 'smol-toml';
import { readJsonOrThrow } from '../core/json-io.js';
import { runEngramMcpSmoke } from './engram-mcp-smoke.js';

type Entry = Record<string, unknown>;
type Source = [tool: string, scope: string, file: string, ...keys: string[]];
function sources(root: string, home: string, app: string): Source[] {
  return [
    ['OpenCode', 'user', join(home, '.config/opencode/opencode.json'), 'mcp.servers', 'mcp'],
    ['Codex', 'user', join(home, '.codex/config.toml'), 'mcp_servers'],
    ['Codex', 'appdata', join(app, 'codex/config.toml'), 'mcp_servers'],
    ['ZCode', 'workspace', join(root, '.zcode/config.json'), 'mcp.servers', 'mcpServers'],
    ['MiniMax Code', 'user', join(home, '.minimax/mcp.json'), 'mcpServers'],
    ['GitHub Copilot', 'workspace', join(root, '.vscode/mcp.json'), 'servers'],
    ['GitHub Copilot', 'user', join(app, 'Code/User/mcp.json'), 'servers'],
    ['Antigravity', 'user', join(home, '.gemini/config/mcp_config.json'), 'mcpServers', 'servers'],
    ['Kimi', 'workspace', join(root, '.kimi-code/mcp.json'), 'mcpServers'],
    ['Kimi', 'user', join(home, '.kimi-code/mcp.json'), 'mcpServers'],
    ['Qoder', 'user', join(home, '.qoder/settings.json'), 'mcpServers'],
  ];
}

function readEntry(file: string, keys: string[]): unknown {
  const config = file.endsWith('.toml') ? parse(readFileSync(file, 'utf8')) : readJsonOrThrow(file);
  for (const key of keys) {
    const servers = key.split('.').reduce<unknown>((v, k) => (v as Entry)?.[k], config);
    if (servers && typeof servers === 'object' && Object.hasOwn(servers, 'engram'))
      return (servers as Entry).engram;
  }
  return undefined;
}

const executable = process.platform === 'win32' ? 'engram.exe' : 'engram';
function fromPath() {
  return (process.env.PATH ?? '')
    .split(delimiter)
    .filter(isAbsolute)
    .map((dir) => join(dir, executable))
    .find((file) => existsSync(file));
}

export function safeLaunch(raw: unknown, trusted: string, pathBin: string | undefined) {
  if (!raw || typeof raw !== 'object') return null;
  const entry = raw as Entry;
  if (
    Object.keys(entry).some(
      (k) =>
        !['command', 'args', 'enabled', 'configured', 'builtin', 'type', 'transport'].includes(k),
    )
  )
    return null;
  if (
    ['enabled', 'configured'].some((k) => k in entry && entry[k] !== true) ||
    ('builtin' in entry && entry.builtin !== false)
  )
    return null;
  if (['type', 'transport'].some((k) => k in entry && entry[k] !== 'local' && entry[k] !== 'stdio'))
    return null;
  const vector = Array.isArray(entry.command);
  if (vector && 'args' in entry) return null;
  const cmd = vector ? (entry.command as unknown[])[0] : entry.command;
  const args = vector ? (entry.command as unknown[]).slice(1) : entry.args;
  const resolved = cmd === 'engram' || cmd === executable ? pathBin : cmd;
  if (typeof resolved !== 'string' || !isAbsolute(resolved) || normalize(resolved) !== trusted)
    return null;
  if (
    !Array.isArray(args) ||
    args[0] !== 'mcp' ||
    args[1] !== '--tools=agent' ||
    !(args.length === 2 || (args.length === 3 && args[2] === '--project=gentle-vanguard'))
  )
    return null;
  return { command: trusted, args: args as string[] };
}

export async function probeHostEngram(
  root: string,
  home = homedir(),
  app = process.env.APPDATA || join(home, 'AppData/Roaming'),
  pathBin = fromPath(),
  smoke = runEngramMcpSmoke,
) {
  const trusted = join(home, 'bin', executable);
  const runs = new Map<string, Awaited<ReturnType<typeof smoke>>>();
  const checks = [];
  const configs = sources(root, home, app);
  for (const [tool, scope, file, ...keys] of configs) {
    if (!existsSync(file)) continue;
    let entry;
    try {
      entry = readEntry(file, keys);
    } catch {
      checks.push({ tool, scope, status: 'invalid-config' });
      continue;
    }
    if (entry === undefined) continue;
    const launch = safeLaunch(entry, trusted, pathBin);
    if (!launch || !existsSync(trusted)) {
      checks.push({ tool, scope, status: 'unverified' });
      continue;
    }
    const key = JSON.stringify(launch);
    let result = runs.get(key);
    if (!result) {
      result = await smoke('gentle-vanguard', launch);
      runs.set(key, result);
    }
    const { status, toolCount, listProjectsOk, missingTools } = result;
    checks.push({ tool, scope, status, toolCount, listProjectsOk, missingTools });
  }
  for (const tool of new Set(configs.map(([name]) => name))) {
    if (!checks.some((c) => c.tool === tool))
      checks.push({ tool, scope: 'none', status: 'missing' });
  }
  return { scope: 'local-stdio-replay', distinctLaunches: runs.size, checks };
}
