/** Local experiment only. Never write capability, routing or approval state. */
import { freemem } from 'node:os';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import { requireLocalOllama } from '../ml/local-probe-policy.js';
const model = 'qwen2.5-coder:7b';
const cases = [
  { word: 'vanguard', a: 17, b: 25, sum: 42, count: 8, reversed: 'draugnav' },
  { word: 'esquimal', a: 18, b: 28, sum: 46, count: 8, reversed: 'lamiuqse' },
  { word: 'proyecto', a: 19, b: 31, sum: 50, count: 8, reversed: 'otceyorp' },
  { word: 'mariposa', a: 20, b: 34, sum: 54, count: 8, reversed: 'asopiram' },
  { word: 'teclados', a: 21, b: 37, sum: 58, count: 8, reversed: 'sodalcet' },
  { word: 'campanas', a: 22, b: 40, sum: 62, count: 8, reversed: 'sanapmac' },
  { word: 'ruta', a: 23, b: 43, sum: 66, count: 4, reversed: 'atur' },
  { word: 'nativo', a: 24, b: 46, sum: 70, count: 6, reversed: 'ovitan' },
  { word: 'intervalos', a: 25, b: 49, sum: 74, count: 10, reversed: 'solavretni' },
  { word: 'pantalla', a: 26, b: 52, sum: 78, count: 8, reversed: 'allatnap' },
  { word: 'archivo', a: 27, b: 55, sum: 82, count: 7, reversed: 'ovihcra' },
  { word: 'lector', a: 28, b: 58, sum: 86, count: 6, reversed: 'rotcel' },
];
const operands = z
  .object({ a: z.number().int(), b: z.number().int(), word: z.string().regex(/^[a-z]{1,32}$/) })
  .strict();
const result = z
  .object({ sum: z.number().int(), reversed: z.string(), count: z.number().int() })
  .strict();
type Mode = 'direct' | 'assisted';

export function scoreTrial(i: number, mode: Mode, payload: unknown): boolean {
  const expected = cases[i];
  if (!expected) throw Error('Unknown case');
  let answer = payload;
  if (mode === 'assisted') {
    const parsed = operands.safeParse(payload);
    if (!parsed.success) return false;
    const { a, b, word } = parsed.data;
    if (a !== expected.a || b !== expected.b || word !== expected.word) return false;
    answer = { sum: a + b, reversed: [...word].reverse().join(''), count: word.length };
  }
  const r = result.safeParse(answer);
  return (
    r.success &&
    r.data.sum === expected.sum &&
    r.data.reversed === expected.reversed &&
    r.data.count === expected.count
  );
}

async function compare() {
  await requireLocalOllama(model);
  const modes: Mode[] = ['direct', 'assisted'];
  for (const [i, { a, b, word }] of cases.entries()) {
    for (const mode of i % 2 ? [...modes].reverse() : modes) {
      if (freemem() < 3 * 1024 ** 3) throw Error('Insufficient free memory');
      const content =
        mode === 'direct'
          ? 'Responde SOLO con JSON valido, sin markdown ni explicaciones. Forma exacta: {"sum": <numero>, "reversed": "<texto>", "count": <numero>}\nsum = ' +
            a +
            ' + ' +
            b +
            '\nreversed = el texto "' +
            word +
            '" escrito al reves\ncount = cantidad de letras de "' +
            word +
            '"'
          : 'Extrae los operandos sin resolver. Devuelve solo JSON {"a":numero,"b":numero,"word":"texto"} para estas operaciones: sumar ' +
            a +
            ' y ' +
            b +
            ', invertir y contar las letras de "' +
            word +
            '".';
      const start = performance.now();
      const r = await fetch('http://127.0.0.1:11434/api/chat', {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(90000),
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          model,
          stream: false,
          format: 'json',
          keep_alive: '1m',
          options: { num_ctx: 4096, num_predict: 128, temperature: 0, seed: 41 },
          messages: [{ role: 'user', content }],
        }),
      });
      if (!r.ok) throw Error('HTTP ' + r.status);
      const d = await r.json();
      if (!d.done || d.model !== model || d.message.tool_calls?.length)
        throw Error('Unexpected response');
      const correct =
        d.done_reason === 'stop' && scoreTrial(i, mode, JSON.parse(d.message.content));
      console.log(
        JSON.stringify({
          model,
          i,
          mode,
          correct,
          ms: Math.round(performance.now() - start),
          loadMs: Math.round(d.load_duration / 1e6),
          tokens: d.eval_count,
        }),
      );
    }
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await compare();
