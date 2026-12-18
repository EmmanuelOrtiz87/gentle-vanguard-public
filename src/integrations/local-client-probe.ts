/** Local evidence only. Never start a desktop app, submit prompts or retain raw command output. */
import { statSync } from 'node:fs';
import { delimiter, isAbsolute, join } from 'node:path';
import { readJsonOrNull } from '../core/json-io.js';
import { runSync } from '../core/run-command.js';

const commands = new Map([
  ['OpenCode', 'opencode'],
  ['Codex', 'codex'],
  ['GitHub Copilot', 'copilot'],
  ['Kimi', 'kimi'],
  ['Qoder', 'qodercli'],
]);

/** Optional Windows plugins. Presence on PATH does not establish login or MCP health. */
export function antigravityPrerequisites(env: NodeJS.ProcessEnv) {
  if (!env.USERPROFILE) return [];
  const configRoot = join(env.USERPROFILE, '.gemini/config');
  const settings = readJsonOrNull<{
    plugins?: Record<string, { disabledForReview?: boolean; enabled?: boolean }>;
  }>(join(configRoot, 'config.json'));
  const dirs = (env.PATH ?? env.Path ?? '').split(delimiter).filter(isAbsolute);
  const plugins = [
    { plugin: 'flutter', requires: ['dart'] },
    { plugin: 'data-agent-kit-plugin', requires: ['node', 'gcloud'] },
  ];
  return plugins.flatMap(({ plugin, requires }) => {
    const path = join(configRoot, 'plugins', plugin, 'plugin.json');
    const manifest = readJsonOrNull<{ version?: unknown }>(path);
    if (!manifest) return [];
    const version =
      typeof manifest.version === 'string' && /^\d+\.\d+\.\d+$/.test(manifest.version)
        ? manifest.version
        : null;
    const missingFromPath = requires.filter(
      (name) =>
        !dirs.some((dir) =>
          ['.exe', '.cmd', '.bat'].some((ext) => {
            try {
              return statSync(join(dir, name + ext), { throwIfNoEntry: false })?.isFile();
            } catch {
              return false;
            }
          }),
        ),
    );
    const state = settings?.plugins?.[plugin];
    const blocked =
      state?.disabledForReview === true
        ? 'permission-review'
        : state?.enabled === false
          ? 'disabled'
          : undefined;
    return [{ plugin, version, missingFromPath, ...(blocked ? { blocked } : {}) }];
  });
}

export function probeLocalClient(
  tool: string,
  run: typeof runSync = runSync,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
) {
  const command = commands.get(tool);
  if (!command) {
    if (platform !== 'win32' || !['MiniMax Code', 'ZCode', 'Antigravity'].includes(tool))
      return { kind: 'desktop', status: 'not-probed' };
    const roots = [env.LOCALAPPDATA && join(env.LOCALAPPDATA, 'Programs'), env.ProgramFiles];
    for (const root of roots) {
      if (!root) continue;
      try {
        const file = statSync(join(root, tool, tool + '.exe'), { throwIfNoEntry: false });
        if (file?.isFile() && file.size > 0)
          return {
            kind: 'desktop',
            status: 'file-present',
            ...(tool === 'Antigravity'
              ? { pluginPrerequisites: antigravityPrerequisites(env) }
              : {}),
          };
      } catch {
        return { kind: 'desktop', status: 'inconclusive' };
      }
    }
    return { kind: 'desktop', status: 'not-found-in-standard-paths' };
  }

  const start = performance.now();
  const result = run(
    command === 'opencode' ? env.GV_OPENCODE_BIN || command : command,
    ['--help'],
    {
      timeout: 12000,
      maxBuffer: 256 * 1024,
    },
  );
  const durationMs = Math.round(performance.now() - start);
  const code = (result.error as NodeJS.ErrnoException | null)?.code;
  const help = result.stdout + '\n' + result.stderr;
  const recognized =
    command === 'opencode'
      ? /^\s*opencode (?:mcp|acp|completion)\b/im.test(help)
      : new RegExp('^\\s*Usage:\\s*' + command + '\\b', 'im').test(help);
  const status =
    code === 'ETIMEDOUT'
      ? 'timeout'
      : code === 'ENOENT'
        ? 'not-found'
        : result.error || result.status !== 0
          ? 'failed'
          : recognized && help.includes('--help') && help.includes('--version')
            ? 'help-confirmed'
            : 'unrecognized-output';
  return { kind: 'cli', command, status, durationMs };
}
