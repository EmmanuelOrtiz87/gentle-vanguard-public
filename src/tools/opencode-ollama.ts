/** Explicit local OpenCode diagnostics. Never register this with startup or routing. */
import { randomInt } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { freemem, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { run } from '../core/run-command.js';
import { requireLocalOllama } from '../ml/local-probe-policy.js';
import { createOpenCodeSession } from './opencode-session-scope.js';
import { acceptsClient, profileEnv } from './session-pairs.js';

const qwen = 'qwen2.5-coder:7b';
const models = [qwen, 'lfm24:latest'];
const selected = 'ollama/' + qwen;

// Ollama may allocate a larger context than the client advertises.
export function requireHeadroom(mode: 'check' | 'catalog', available = freemem()) {
  if (mode === 'check' && (!Number.isFinite(available) || available < 16 * 1024 ** 3))
    throw Error('Need at least 16 GiB available for the Qwen check');
}

export async function localConfig(mode: 'catalog' | 'check', request: typeof fetch = fetch) {
  const ids = mode === 'catalog' ? models : [qwen];
  for (const id of ids) await requireLocalOllama(id, request);
  return {
    enabled_providers: ['ollama'],
    model: selected,
    small_model: selected,
    autoupdate: false,
    share: 'disabled',
    permission: 'deny',
    plugin: [],
    mcp: {},
    agent: { title: { disable: true }, summary: { disable: true }, build: { temperature: 0 } },
    provider: {
      ollama: {
        npm: '@ai-sdk/openai-compatible',
        name: 'Ollama',
        options: { baseURL: 'http://127.0.0.1:11434/v1' },
        models: Object.fromEntries(
          ids.map((id) => [
            id,
            { name: id, tool_call: false, limit: { context: 8192, output: 128 } },
          ]),
        ),
      },
    },
  };
}

export function planLocal(mode: string, marker: string) {
  if (mode === 'catalog') return ['models', 'ollama', '--pure'];
  if (mode !== 'check' || !/^\d{6}$/.test(marker))
    throw Error('Expected catalog or synthetic check');
  return [
    'run',
    '--pure',
    '--format',
    'json',
    '--model',
    selected,
    'Reply with only these six digits: ' + marker,
  ];
}

export function checkCatalog(text: string) {
  const ids = text
    .trim()
    .split(/\r?\n/)
    .map((s) => s.trim())
    .sort();
  if (
    ids.join('\n') !==
    models
      .map((id) => 'ollama/' + id)
      .sort()
      .join('\n')
  )
    throw Error('Unexpected local catalog');
  return ids;
}

export function checkAnswer(text: string, marker: string) {
  const events = text
    .trim()
    .split(/\r?\n/)
    .map((line) => JSON.parse(line));
  const session = events[0]?.sessionID;
  const end = events.at(-1);
  if (
    typeof session !== 'string' ||
    !session.trim() ||
    events.some(
      (e) => e.sessionID !== session || !['step_start', 'text', 'step_finish'].includes(e.type),
    ) ||
    events.filter((e) => e.type === 'step_finish').length !== 1 ||
    events.some((e) => e.type === 'text' && typeof e.part?.text !== 'string') ||
    end.type !== 'step_finish' ||
    end.part?.reason !== 'stop' ||
    !Number.isSafeInteger(end.part.tokens?.output) ||
    end.part.tokens.output < 1 ||
    events
      .filter((e) => e.type === 'text')
      .map((e) => e.part.text)
      .join('')
      .trim() !== marker
  )
    throw Error('Missing, unexpected or incomplete OpenCode response');
  return { match: true, outputTokens: end.part.tokens.output };
}

async function main([mode, exe, ...extra]: string[]) {
  if (
    (mode !== 'catalog' && mode !== 'check') ||
    !exe ||
    !acceptsClient('opencode', exe) ||
    extra.length
  )
    throw Error('Expected catalog|check and absolute path to opencode.exe');
  requireHeadroom(mode);
  const config = await localConfig(mode);
  const profile = mkdtempSync(join(tmpdir(), 'gv-local-profile-'));
  const cwd = mkdtempSync(join(tmpdir(), 'gv-local-empty-'));
  writeFileSync(join(profile, 'opencode.json'), JSON.stringify(config), { flag: 'wx' });
  const env = {
    ...profileEnv(profile, process.env, 'opencode'),
    ...createOpenCodeSession(profile),
  };
  const marker = String(randomInt(100000, 1000000));
  requireHeadroom(mode);
  const start = performance.now();
  const child = run(exe, planLocal(mode, marker), {
    cwd,
    env,
    windowsHide: true,
    timeout: 120000,
    stdio: 'pipe',
  });
  child.stdin!.end();
  child.stderr!.resume();
  let stdout = '';
  child.stdout!.setEncoding('utf8').on('data', (s: string) => {
    if (stdout.length + s.length > 250000) child.kill();
    else stdout += s;
  });
  const [code] = await once(child, 'close');
  if (code !== 0) throw Error('OpenCode exit ' + code);
  const proof =
    mode === 'catalog'
      ? { ids: checkCatalog(stdout) }
      : { model: selected, ...checkAnswer(stdout, marker) };
  console.log(JSON.stringify({ mode, ...proof, elapsedMs: Math.round(performance.now() - start) }));
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href)
  await main(process.argv.slice(2));
