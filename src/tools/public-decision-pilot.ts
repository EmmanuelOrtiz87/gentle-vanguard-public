import { freemem } from 'node:os';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { requireLocalOllama } from '../ml/local-probe-policy.js';
import { publicCases } from './public-decision-cases.js';

const url = 'http://127.0.0.1:11434/';
const qwen = 'qwen2.5-coder:7b';
const variants = [
  { client: 'native', model: qwen },
  { client: 'compatible', model: qwen },
  { client: 'native', model: 'lfm24:latest' },
] as const;
const keys = ['one', 'two', 'three', 'four', 'five'];
const schema = {
  type: 'object',
  properties: Object.fromEntries(keys.map((k) => [k, { type: 'string', enum: ['A', 'B'] }])),
  required: keys,
  additionalProperties: false,
};
type Item = {
  name: string;
  size: number;
  digest: string;
  remote_host?: string;
  remote_model?: string;
  context_length?: number;
};

export function batch(start: number) {
  if (!Number.isInteger(start) || start < 0 || start > 25 || start % 5) throw Error('batch');
  return publicCases.slice(start, start + 5).map((c, i) => {
    const flip = (((start + i) * 17) % 31) % 3 === 0;
    return {
      key: keys[i],
      flip,
      line: keys[i] + '. ' + c.question + ' A: ' + (flip ? c.b : c.a) + ' B: ' + (flip ? c.a : c.b),
    };
  });
}

export function decode(start: number, raw: string) {
  const output = JSON.parse(raw);
  if (!output || Object.keys(output).length !== 5) throw Error('shape');
  return batch(start).map(({ key, flip }) => {
    const value = output[key];
    if (value !== 'A' && value !== 'B') throw Error('choice');
    return flip ? (value === 'A' ? 'B' : 'A') : value;
  });
}

async function catalog(path: 'tags' | 'ps') {
  const response = await fetch(url + 'api/' + path, {
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw Error('metadata');
  return ((await response.json()) as { models: Item[] }).models;
}

export function attemptedBatches(jsonl: string) {
  const attempted = new Set<string>();
  for (const line of jsonl.trim().split(/\r?\n/)) {
    const row = JSON.parse(line);
    const id = variants.findIndex((v) => v.model === row.model && v.client === row.client);
    if (id < 0) throw Error('unknown variant');
    if (row.state === 'unavailable') continue;
    batch(row.start);
    if (row.state === 'memory') continue;
    if (!['verified', 'stopped', 'started'].includes(row.state)) throw Error('unknown receipt');
    attempted.add(id + '-' + row.start);
  }
  return attempted;
}

async function runPublicPilot() {
  const dir = join('.session', 'relevo71');
  const ledger = join(dir, 'results.jsonl');
  const attempted = attemptedBatches(readFileSync(ledger, 'utf8'));
  if (![0, 5, 10, 15, 20, 25].every((i) => attempted.has('0-' + i)) || !attempted.has('1-0'))
    throw Error('Missing initial receipts');
  const tags = await catalog('tags');
  for (const [id, { model, client }] of variants.entries()) {
    const pending = [0, 5, 10, 15, 20, 25].filter((i) => !attempted.has(id + '-' + i));
    if (!pending.length) continue;
    const item = tags.find((m) => m.name === model);
    const compatible = client === 'compatible';
    const emit = (fields: object) =>
      appendFileSync(ledger, JSON.stringify({ client, model, ...fields }) + '\n');
    if (
      !item ||
      item.remote_host ||
      item.remote_model ||
      !Number.isSafeInteger(item.size) ||
      item.size <= 0 ||
      !/^[0-9a-f]{64}$/.test(item.digest)
    ) {
      emit({ state: 'unavailable' });
      continue;
    }
    let start = pending[0];
    try {
      await requireLocalOllama(model, fetch);
      for (start of pending) {
        const resident = (await catalog('ps')).find(
          (m) => m.name === model && m.digest === item.digest,
        );
        const free = freemem();
        if (free < (resident ? 0 : item.size) + 1.5 * 2 ** 30) {
          emit({ start, state: 'memory', free, bytes: item.size });
          break;
        }
        const messages = [
          {
            role: 'user',
            content:
              'Choose the best maintenance action for each case. Return JSON with one A or B per key.\n' +
              batch(start)
                .map((x) => x.line)
                .join('\n'),
          },
        ];
        const body = compatible
          ? {
              model,
              messages,
              stream: false,
              temperature: 0,
              max_tokens: 80,
              response_format: {
                type: 'json_schema',
                json_schema: { name: 'choices', strict: true, schema },
              },
            }
          : {
              model,
              messages,
              stream: false,
              think: false,
              format: schema,
              options: {
                temperature: 0,
                num_predict: 80,
                num_ctx: resident?.context_length ?? 4096,
              },
            };
        // An interrupted or concurrent run cannot spend the same five decisions again.
        writeFileSync(join(dir, 'batch-' + id + '-' + start + '.lock'), 'reserved\n', {
          flag: 'wx',
        });
        emit({ start, state: 'started' });
        const before = Date.now();
        const res = await fetch(url + (compatible ? 'v1/chat/completions' : 'api/chat'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
          redirect: 'error',
          signal: AbortSignal.timeout(90000),
        });
        if (!res.ok) throw Error('http');
        const data = await res.json();
        const ms = Date.now() - before;
        const message = compatible ? data.choices?.[0]?.message : data.message;
        const stop = compatible
          ? data.choices?.[0]?.finish_reason === 'stop'
          : data.done && data.done_reason === 'stop';
        if (!stop || message?.tool_calls?.length || data.model !== model)
          throw Error('attribution');
        const choices = decode(start, message.content);
        if (!(await catalog('ps')).some((m) => m.name === model && m.digest === item.digest))
          throw Error('digest');
        emit({
          start,
          state: 'verified',
          digest: item.digest,
          choices,
          ms,
          input: compatible ? data.usage?.prompt_tokens : data.prompt_eval_count,
          output: compatible ? data.usage?.completion_tokens : data.eval_count,
          cached: data.usage?.prompt_tokens_details?.cached_tokens ?? null,
        });
      }
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'unknown';
      emit({
        start,
        state: 'stopped',
        reason: ['shape', 'choice', 'metadata', 'http', 'attribution', 'digest'].includes(reason)
          ? reason
          : 'transport or format',
      });
      return;
    }
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.length !== 3 || process.argv[2] !== '--remaining')
    throw Error('Explicit --remaining required');
  await runPublicPilot();
}
