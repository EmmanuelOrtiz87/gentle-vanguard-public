import { pathToFileURL } from 'node:url';
import { requireLocalOllama } from '../ml/local-probe-policy.js';
import { freemem } from 'node:os';
import { z } from 'zod';
export const cases = [
  [-9, 17, 'café', 8, 'éfac'],
  [101, 203, 'mañana', 304, 'anañam'],
  [8, 0, 'revés', 8, 'séver'],
  [7, 53, 'círculo', 60, 'olucríc'],
  [19, -20, 'vuelo', -1, 'oleuv'],
  [0, 0, 'radar', 0, 'radar'],
  [-42, -8, 'niño', -50, 'oñin'],
  [832, 109, 'relámpago', 941, 'ogapmáler'],
  [56, 72, 'bóveda', 128, 'adevób'],
  [32, 108, 'estación', 140, 'nóicatse'],
  [123, 86, 'cuaderno', 209, 'onredauc'],
  [9, 12, 'ángulo', 21, 'olugná'],
] as const;
for (const [a, b, w, sum, rev] of cases)
  if (a + b !== sum || [...w].reverse().join('') !== rev) throw Error('oracle');
export function matches(input: unknown, [a, b, w, sum, rev]: (typeof cases)[number]) {
  const o = z
    .object({
      a: z.number().int(),
      b: z.number().int(),
      word: z.string().regex(/^[a-záéíóúñ]{1,32}$/),
    })
    .strict()
    .safeParse(input);
  return (
    o.success &&
    o.data.a === a &&
    o.data.b === b &&
    o.data.word === w &&
    o.data.a + o.data.b === sum &&
    [...o.data.word].reverse().join('') === rev &&
    o.data.word.length === w.length
  );
}
async function main() {
  const model = process.argv[2];
  if (!['lfm24:latest', 'qwen2.5-coder:7b'].includes(model)) throw Error('model');
  const cpu = model === 'lfm24:latest';
  const structured = process.argv[3] === '--schema';
  if (process.argv.length > 3 && (!structured || process.argv.length !== 4))
    throw Error('usage: MODEL [--schema]');
  await requireLocalOllama(model);
  let low = freemem();
  if (low < (cpu ? 17 : 7) * 1024 ** 3) throw Error('headroom');
  const ctl = new AbortController();
  const timer = setInterval(() => {
    low = Math.min(low, freemem());
    if (low < 2 * 1024 ** 3) ctl.abort();
  }, 250);
  try {
    for (const [i, [a, b, w]] of cases.entries()) {
      const content =
        (structured
          ? 'Transcribe los dos números en el orden de aparición, con sus signos. Copia la palabra original sin invertirla, con las tildes y la ñ. No calcules nada. Devuelve solo JSON {"a":numero,"b":numero,"word":"texto"}. '
          : 'Extrae los operandos sin resolver. Devuelve solo JSON {"a":numero,"b":numero,"word":"texto"}. ') +
        (i % 2
          ? 'Cuenta e invierte "' + w + '". También suma ' + a + ' y ' + b + '.'
          : 'Suma ' + a + ' y ' + b + ', invierte y cuenta las letras de "' + w + '".');
      const start = Date.now();
      const r = await fetch('http://127.0.0.1:11434/api/' + (cpu ? 'generate' : 'chat'), {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.any([ctl.signal, AbortSignal.timeout(100000)]),
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          model,
          stream: false,
          format: structured
            ? {
                type: 'object',
                properties: {
                  a: { type: 'integer' },
                  b: { type: 'integer' },
                  word: { type: 'string' },
                },
                required: ['a', 'b', 'word'],
                additionalProperties: false,
              }
            : 'json',
          keep_alive: i === cases.length - 1 ? 0 : '1m',
          options: {
            ...(cpu ? { num_gpu: 0, num_thread: 4 } : {}),
            num_ctx: cpu ? 1024 : 4096,
            num_predict: 96,
            temperature: 0,
            seed: 42,
          },
          ...(cpu
            ? {
                raw: true,
                prompt:
                  '<|im_start|>system\n' +
                  (structured
                    ? 'Extract inputs. Preserve spelling exactly. Never calculate or reverse.'
                    : 'Return only the final JSON object.') +
                  '<|im_end|>\n<|im_start|>user\n' +
                  content +
                  '<|im_end|>\n<|im_start|>assistant\n<think></think>\n',
              }
            : { messages: [{ role: 'user', content }] }),
        }),
      });
      if (!r.ok) throw Error('HTTP ' + r.status);
      const d = z
        .object({
          model: z.string(),
          done: z.boolean(),
          done_reason: z.string().optional(),
          response: z.string().optional(),
          message: z
            .object({ content: z.string(), tool_calls: z.array(z.unknown()).optional() })
            .optional(),
        })
        .parse(await r.json());
      if (d.model !== model || !d.done || d.message?.tool_calls?.length) throw Error('response');
      const output = cpu ? d.response : d.message?.content;
      const correct = d.done_reason === 'stop' && !!output && matches(JSON.parse(output), cases[i]);
      console.log(
        JSON.stringify({ i, correct, ms: Date.now() - start, low: Math.floor(low / 1024 ** 2) }),
      );
    }
  } finally {
    clearInterval(timer);
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
