import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { pathToFileURL } from 'node:url';
import { requireLocalOllama } from '../ml/local-probe-policy.js';
import { LOCAL_EDITORIAL_MODEL } from '../agents/editorial-local.js';

const primary = LOCAL_EDITORIAL_MODEL.slice('ollama/'.length);
export function selectedModel(args: string[]) {
  if (!args.length) return primary;
  if (args.length === 1 && args[0] === '--lfm') return 'lfm24:latest';
  throw Error('Usage: npm run models:reliability [-- --lfm]');
}

function sample(index: number) {
  const id = randomInt(10000, 99999);
  const ticket = randomBytes(5).toString('hex');
  const records = [
    { id, code: ticket, units: randomInt(1, 19) },
    { id: id + 1, code: randomBytes(5).toString('hex'), units: randomInt(20, 39) },
  ];
  if (index % 2) records.reverse();
  return { id, ticket, records };
}
type Mode = 'plain' | 'schema' | 'extract';
function challenge(input: ReturnType<typeof sample>, mode: Mode) {
  const { id, ticket, records } = input;
  const units = records.map((r) => r.units);
  const extract = mode === 'extract';
  const key = extract ? 'units' : 'total';
  const instruction = extract
    ? 'units is the list of integer units across BOTH records in input order'
    : 'total is the sum of units across BOTH records as an integer';
  const prompt =
    'Return only a compact JSON object with exactly two keys. ticket is the code of the record with id ' +
    id +
    '. ' +
    instruction +
    '. Records: ' +
    JSON.stringify(records);
  const format = {
    type: 'object',
    properties: {
      ticket: { type: 'string' },
      [key]: extract ? { type: 'array', items: { type: 'integer' } } : { type: 'integer' },
    },
    required: ['ticket', key],
    additionalProperties: false,
  };
  return {
    prompt,
    format,
    expected: { ticket, [key]: extract ? units : units.reduce((a, b) => a + b, 0) },
  };
}

interface Reply {
  model?: string;
  done?: boolean;
  done_reason?: string;
  load_duration?: number;
  eval_duration?: number;
  message?: { role?: string; tool_calls?: unknown; content?: string };
}
export function assess(reply: Reply, model: string, expected: Record<string, unknown>) {
  if (reply?.model !== model) return 'model-mismatch';
  if (reply.done !== true) return 'unfinished';
  if (reply.done_reason !== 'stop')
    return reply.done_reason === 'length' ? 'length' : 'abnormal-stop';
  if (reply.message?.role !== 'assistant') return 'wrong-role';
  if (reply.message.tool_calls !== undefined && !isDeepStrictEqual(reply.message.tool_calls, []))
    return 'tool-call';
  if (typeof reply.message.content !== 'string') return 'missing-content';
  let actual: unknown;
  try {
    actual = JSON.parse(reply.message.content);
  } catch {
    return 'invalid-json';
  }
  if (isDeepStrictEqual(actual, expected)) return 'verified';
  if (
    !actual ||
    typeof actual !== 'object' ||
    Array.isArray(actual) ||
    !isDeepStrictEqual(Object.keys(actual).sort(), Object.keys(expected).sort())
  )
    return 'wrong-shape';
  return (
    Object.entries(expected)
      .filter(([key, value]) => !isDeepStrictEqual((actual as Record<string, unknown>)[key], value))
      .map(([key]) => key)
      .join('+') + '-mismatch'
  );
}

export async function measure(args: string[], request: typeof fetch = fetch) {
  const model = selectedModel(args);
  const attempts: Array<{
    index: number;
    mode: Mode;
    state: string;
    phase?: string;
    ms?: number;
    loadMs?: number | null;
    evalMs?: number | null;
  }> = [];
  let unavailable = false;
  const generatedAt = new Date().toISOString();
  const ms = (v?: number) => (typeof v === 'number' ? Math.round(v / 1e6) : null);
  for (let index = 0; index < 4; index++) {
    const input = sample(index);
    const modes: Mode[] =
      index % 2 ? ['schema', 'plain', 'extract'] : ['plain', 'schema', 'extract'];
    for (const mode of modes) {
      const row = { index, mode };
      if (unavailable) {
        attempts.push({ ...row, state: 'skipped' });
        continue;
      }
      const { prompt, format, expected } = challenge(input, mode);
      let phase = 'preflight';
      let start = performance.now();
      try {
        await requireLocalOllama(model, request);
        phase = 'chat';
        start = performance.now();
        const response = await request('http://127.0.0.1:11434/api/chat', {
          method: 'POST',
          redirect: 'error',
          signal: AbortSignal.timeout(45000),
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            model,
            stream: false,
            think: false,
            ...(mode === 'plain' ? {} : { format }),
            options: { temperature: 0, num_predict: 96, num_ctx: 2048 },
            messages: [{ role: 'user', content: prompt }],
          }),
        });
        if (!response.ok) throw Error('HTTP ' + response.status);
        const reply = (await response.json()) as Reply;
        const state = assess(reply, model, expected);
        attempts.push({
          ...row,
          state,
          ms: Math.round(performance.now() - start),
          loadMs: ms(reply?.load_duration),
          evalMs: ms(reply?.eval_duration),
        });
        if (state === 'model-mismatch') unavailable = true;
      } catch (error) {
        unavailable = true;
        attempts.push({
          ...row,
          phase,
          state:
            error instanceof Error && error.name === 'TimeoutError' ? 'timeout' : 'unavailable',
          ms: Math.round(performance.now() - start),
        });
      }
    }
  }
  const summary = ['plain', 'schema', 'extract'].map((mode) => {
    const rows = attempts.filter((a) => a.mode === mode);
    return {
      mode,
      verified: rows.filter((a) => a.state === 'verified').length,
      skipped: rows.filter((a) => a.state === 'skipped').length,
      total: rows.length,
    };
  });
  return {
    generatedAt,
    model,
    summary,
    attempts,
    allVerified: attempts.every((a) => a.state === 'verified'),
  };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const report = await measure(process.argv.slice(2));
  const dir = '.runtime/local-reliability';
  mkdirSync(dir, { recursive: true });
  const path = dir + '/' + randomUUID() + '.json';
  writeFileSync(path, JSON.stringify(report, null, 2), { flag: 'wx' });
  console.log(JSON.stringify({ path, ...report }));
  if (!report.allVerified) process.exitCode = 1;
}
