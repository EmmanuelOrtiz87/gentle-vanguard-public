import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

// Native Node TypeScript, no dependencies or network on the PreToolUse path.
export function matchesSelector(command: string) {
  const [exe, ...args] = command.trimStart().split(/\s+/, 6);
  if (/^(npm|pnpm)(\.cmd)?$/i.test(exe)) {
    if (args[0] === '--silent') args.shift();
    if (args.shift() !== 'run') return false;
    if (args[0] === '--silent') args.shift();
    return /^(model:[\w:-]+|session:autostart[\w:-]*)$/.test(args[0] ?? '');
  }
  if (!/^node(\.exe)?$/i.test(exe) || args[0] !== '--import' || args[1] !== 'tsx') return false;
  const file = (args[2] ?? '').replaceAll('\\', '/').replace(/^\.\//, '');
  return /^(src\/(ml\/model-[\w-]+|(core|session)\/session-autostart[\w-]*)|scripts\/utilities\/MODEL-ROUTER\/model-switch)\.ts$/.test(
    file,
  );
}

type Host = 'opencode' | 'copilot' | 'qoder' | 'minimax';

export function scopedCommand(host: Host, id: unknown, command: unknown, powershell: boolean) {
  if (
    typeof id !== 'string' ||
    !id.trim() ||
    typeof command !== 'string' ||
    !matchesSelector(command)
  )
    return;
  const key = createHash('sha256')
    .update(host + ':' + id.trim())
    .digest('hex');
  const variable = 'GV_' + host.toUpperCase() + '_CHAT_KEY';
  if (!powershell) {
    const scoped = 'export GV_ACTIVE_TOOL=' + host + ' ' + variable + '=' + key + '; ' + command;
    return '(' + scoped + '\n)';
  }
  const prefix = "$env:GV_ACTIVE_TOOL='" + host + "'; $env:" + variable + "='" + key + "'; ";
  // A persistent PowerShell must not pass this identity on to the next tool call.
  return (
    '& { $gvPreviousTool=$env:GV_ACTIVE_TOOL; $gvPreviousKey=$env:' +
    variable +
    '; try { ' +
    prefix +
    command +
    '\n} finally { $env:GV_ACTIVE_TOOL=$gvPreviousTool; $env:' +
    variable +
    '=$gvPreviousKey } }'
  );
}

export function rewrite(
  input: unknown,
  windows = process.platform === 'win32',
  host: 'minimax' | 'qoder' = 'minimax',
) {
  if (!input || typeof input !== 'object') return;
  const { hook_event_name, tool_name, tool_input, session_id } = input as Record<string, unknown>;
  if (
    hook_event_name !== 'PreToolUse' ||
    tool_name !== (host === 'qoder' ? 'Bash' : 'bash') ||
    !tool_input ||
    typeof tool_input !== 'object'
  )
    return;
  const command = scopedCommand(
    host,
    session_id,
    (tool_input as Record<string, unknown>).command,
    windows && host !== 'qoder',
  );
  if (!command) return;
  return {
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      updatedInput: { ...tool_input, command },
    },
  };
}

export function copilotHook(input: unknown) {
  if (!input || typeof input !== 'object') return;
  const { sessionId, toolName, toolArgs } = input as Record<string, unknown>;
  if (toolName !== 'powershell' && toolName !== 'bash' && toolName !== 'shell') return;
  const args: unknown =
    typeof toolArgs === 'string' && toolArgs.trimStart().startsWith('{')
      ? JSON.parse(toolArgs)
      : toolArgs;
  if (!args || typeof args !== 'object' || !('command' in args)) return;
  const command = scopedCommand(
    'copilot',
    sessionId,
    args.command,
    toolName === 'powershell' || (toolName === 'shell' && process.platform === 'win32'),
  );
  if (command) return { modifiedArgs: { ...args, command } };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const input: unknown = JSON.parse(readFileSync(0, 'utf8'));
  const host = process.argv[2];
  const output =
    host === 'copilot'
      ? process.platform === 'win32' && !process.env.GITHUB_ACTIONS
        ? copilotHook(input)
        : undefined
      : rewrite(input, undefined, host === 'qoder' ? host : 'minimax');
  if (output) process.stdout.write(JSON.stringify(output));
}
