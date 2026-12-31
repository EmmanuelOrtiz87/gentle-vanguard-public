import { inspectMiniMax } from './minimax-capture.js';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { cliEvidence, desktopEvidence, miniPrompt } from './client-task-evidence.js';

import { runSync } from '../core/run-command.js';
import { prepareLab, observation } from './client-lab.js';

const codexModel = 'gpt-6.1-sol';
type Client = 'codex' | 'copilot' | 'minimax';
async function setup(host: Client, id: number) {
  const { challenges } = prepareLab(id, await observation(id), host);
  return { row: challenges[0] };
}

function launch(
  host: 'codex' | 'copilot',
  row: ReturnType<typeof prepareLab>['challenges'][number],
) {
  if (row.host !== host) throw Error('Client mismatch');
  const prompt = row.prompt.replace(
    'Sin terminal, herramientas de archivos, escrituras, búsquedas ni delegación.',
    'Usá solo la skill y engramlab. No escribas, no delegues ni accedas a otros archivos.',
  );
  const server = {
    command: 'engram',
    args: ['mcp', '--tools=mem_get_observation', '--project', 'gentle-vanguard'],
  };
  const args =
    host === 'codex'
      ? [
          'exec',
          '--ignore-user-config',
          '--ephemeral',
          '--json',
          '--sandbox',
          'read-only',
          '-m',
          codexModel,
          '-c',
          'mcp_servers.engramlab.command="engram"',
          '-c',
          'mcp_servers.engramlab.args=' + JSON.stringify(server.args),
          '-c',
          'approval_policy="never"',
          '$gv-lab ' + prompt,
        ]
      : [
          '--trust-folder',
          '--no-custom-instructions',
          '--no-auto-update',
          '--no-ask-user',
          '--disable-builtin-mcps',
          '--sync-session=off',
          '--additional-mcp-config',
          JSON.stringify({
            mcpServers: { engramlab: { ...server, type: 'local', tools: ['mem_get_observation'] } },
          }),
          '--allow-tool=skill',
          '--allow-tool=engramlab(mem_get_observation)',
          '--deny-tool=shell',
          '--deny-tool=write',
          '--output-format',
          'json',
          '-p',
          prompt,
        ];
  const options = { cwd: row.folder, timeout: 180000, maxBuffer: 4 * 1024 * 1024 };
  if (process.platform !== 'win32') return runSync(host, args, options);
  if (!process.env.APPDATA) throw Error('Missing npm installation root');
  const entry = host === 'codex' ? '@openai/codex/bin/codex.js' : '@github/copilot/npm-loader.js';
  return runSync(
    process.execPath,
    [join(process.env.APPDATA, 'npm/node_modules', entry), ...args],
    options,
  );
}

export function parseTask(args: string[]) {
  const [host, raw, mode] = args;
  if (args.length !== 3 || !/^[1-9]\d{0,12}$/.test(raw))
    throw Error('Expected client, synthetic observation id and explicit mode');
  const id = Number(raw);
  if ((host === 'codex' || host === 'copilot') && mode === '--use-quota')
    return { host, id, mode } as const;
  if (host === 'minimax' && (mode === '--prepare' || mode === '--check-ui' || mode === '--capture'))
    return { host, id, mode } as const;
  throw Error(
    'Expected codex|copilot <id> --use-quota or minimax <id> --prepare|--check-ui|--capture',
  );
}
async function stdin() {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > 256 * 1024) throw Error('UI evidence too large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}
async function main() {
  const { host, id, mode } = parseTask(process.argv.slice(2));
  const { row } = await setup(host, id);
  if (mode === '--prepare') {
    console.log(
      JSON.stringify({ surface: 'minimax-desktop', folder: row.folder, prompt: miniPrompt(id) }),
    );
    return;
  }
  const started = new Date().toISOString();
  const dir = '.runtime/client-qualification';
  const capture = mode === '--capture' ? inspectMiniMax(row, id) : undefined;
  if (capture) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, 'capture-' + randomUUID() + '.json'),
      JSON.stringify(capture.diagnostic),
      { flag: 'wx' },
    );
    if (!capture.result) {
      console.error(JSON.stringify(capture.diagnostic));
      if (capture.diagnostic.category === 'incomplete')
        console.error('Desplegá el resumen y el detalle de herramientas de la tarea terminada.');
      else if (capture.diagnostic.category !== 'reader')
        console.error('Mostrá la tarea solicitada en una sola ventana de MiniMax Code.');
      process.exitCode = 1;
      return;
    }
  }
  const result =
    capture?.result ??
    (host === 'minimax'
      ? desktopEvidence(row, id, await stdin())
      : cliEvidence(row, id, launch(host, row)));
  mkdirSync(dir, { recursive: true });
  const path = dir + '/task-' + randomUUID() + '.json';
  const report = {
    started,
    id,
    ...(host === 'codex' ? { requestedModel: codexModel } : {}),
    durationMs: Date.now() - Date.parse(started),
    result,
  };
  writeFileSync(path, JSON.stringify(report, null, 2), { flag: 'wx' });
  console.log(JSON.stringify({ path, ...report }));
  if (!('verified' in result ? result.verified : result.matched)) process.exitCode = 1;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
