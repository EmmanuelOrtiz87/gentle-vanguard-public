/** Local-only readback. No provider routing, external prompts or arbitrary tool dispatch. */
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { readJsonOrThrow } from '../core/json-io.js';
import { parseToolCallFromText } from '../eval/ollama-agent-substrate.js';
import { DEFAULT_OLLAMA_MODEL } from '../eval/ollama-substrate.js';

const file = 'sample.json';
const tools = [
  {
    type: 'function',
    function: {
      name: 'read_file',
      description: 'Read a local file',
      parameters: {
        type: 'object',
        properties: { path: { type: 'string', description: 'Relative file path' } },
        required: ['path'],
      },
    },
  },
];

type Item = { name?: string; digest?: string; remote_model?: string; remote_host?: string };
type Message = {
  role: string;
  content?: string;
  tool_calls?: { function?: { name?: string; arguments?: unknown } }[];
};

export function readRequest(message: Message) {
  if (message.role !== 'assistant') return null;
  const calls = message.tool_calls ?? [];
  if (calls.length > 1) return null;
  const fn = calls.length
    ? calls[0].function
    : parseToolCallFromText(message.content ?? '')?.function;
  if (fn?.name !== 'read_file') return null;
  let args = fn.arguments;
  if (typeof args === 'string') {
    try {
      args = JSON.parse(args);
    } catch {
      return null;
    }
  }
  if (
    !args ||
    typeof args !== 'object' ||
    Object.keys(args).length !== 1 ||
    !('path' in args) ||
    args.path !== file
  )
    return null;
  return calls.length ? 'structured' : 'text-adapter';
}

export async function probeOllamaReadback(http: typeof fetch = fetch, native = false) {
  const model = native ? 'qwen3:1.7b' : DEFAULT_OLLAMA_MODEL;
  const started = Date.now();
  const signal = AbortSignal.timeout(90000);
  let phase = 'inventory';
  const request = async <T>(endpoint: string, body?: unknown): Promise<T> => {
    const response = await http('http://127.0.0.1:11434/api/' + endpoint, {
      signal,
      redirect: 'error',
      ...(body
        ? {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          }
        : {}),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error('Ollama unavailable');
    }
    return response.json() as Promise<T>;
  };
  try {
    const item = (await request<{ models: Item[] }>('tags')).models.find((m) => m.name === model);
    if (!item?.digest || item.remote_host || item.remote_model)
      return { model, status: 'no-local-model' };
    const info = await request<Item & { capabilities?: string[] }>('show', { model });
    if (info.remote_host || info.remote_model || !info.capabilities?.includes('tools'))
      return { model, status: 'unsupported' };
    const warm = (await request<{ models: Item[] }>('ps')).models.some(
      (m) => m.digest === item.digest,
    );
    const chat = async (messages: Message[], first: boolean) => {
      const reply = await request<{ model: string; message: Message; done: boolean }>('chat', {
        model,
        messages,
        stream: false,
        ...(native ? { think: false } : {}),
        options: { temperature: 0, num_ctx: 2048, num_predict: 100 },
        ...(first ? { tools } : {}),
        ...(warm ? {} : { keep_alive: first ? '30s' : 0 }),
      });
      if (!reply.done || reply.model !== model || reply.message?.role !== 'assistant')
        throw new Error('Incomplete response');
      return reply.message;
    };
    phase = 'request';
    const task: Message = {
      role: 'user',
      content: 'Use read_file to read sample.json. Return only the value of its ticket field.',
    };
    const answer = await chat([task], true);
    const mode = readRequest(answer);
    if (!mode || (native && mode !== 'structured')) return { model, status: 'invalid-request' };
    phase = 'readback';
    const ticket = randomBytes(6).toString('hex');
    const dir = mkdtempSync(join(tmpdir(), 'gv-ollama-'));
    try {
      const path = join(dir, file);
      writeFileSync(path, JSON.stringify({ ticket }), { flag: 'wx' });
      const sample = readJsonOrThrow<{ ticket: string }>(path);
      const result = await chat(
        [
          task,
          answer,
          { role: 'tool', content: JSON.stringify(sample) },
          {
            role: 'user',
            content:
              'Output only the raw ticket value, without quotes, punctuation, markdown or explanation.',
          },
        ],
        false,
      );
      const verified = !result.tool_calls?.length && result.content?.trim() === ticket;
      return {
        model,
        mode,
        status: verified ? 'verified' : 'mismatch',
        elapsedMs: Date.now() - started,
      };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  } catch {
    return { model, status: 'inconclusive', phase };
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void probeOllamaReadback(fetch, true).then((result) => {
    console.log(JSON.stringify(result));
    if (result.status !== 'verified') process.exitCode = 1;
  });
}
