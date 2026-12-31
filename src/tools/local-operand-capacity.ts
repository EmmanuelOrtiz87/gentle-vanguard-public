/** Read-only preflight for local-operand-validation. Never infer, unload or change routing. */
import { freemem } from 'node:os';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import { requireLocalOllama } from '../ml/local-probe-policy.js';

const models = [
  ['lfm24:latest', 17],
  ['qwen2.5-coder:7b', 7],
] as const;
const modelRow = z.object({ name: z.string().min(1) });
const inventory = z.object({ models: z.array(modelRow) });
const runners = z.object({
  models: z.array(
    modelRow.extend({
      context_length: z.number().int().positive().optional(),
      size: z.number().int().nonnegative().optional(),
    }),
  ),
});

export async function capacity(http: typeof fetch = fetch, available = freemem) {
  async function read(endpoint: 'tags' | 'ps') {
    const res = await http('http://127.0.0.1:11434/api/' + endpoint, {
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) throw Error('Ollama inventory HTTP ' + res.status);
    return res.json();
  }
  const installed = inventory.parse(await read('tags')).models;
  const confirmed = new Set<string>();
  for (const [name] of models) {
    if (!installed.some((row) => row.name === name)) continue;
    await requireLocalOllama(name, http);
    confirmed.add(name);
  }
  const active = runners.parse(await read('ps')).models;
  const free = z.number().int().nonnegative().parse(available());
  return {
    freeMiB: Math.floor(free / 2 ** 20),
    resident: active.map((row) => ({
      model: models.find(([name]) => name === row.name)?.[0] ?? 'other',
      context: row.context_length ?? null,
      reportedMiB: row.size === undefined ? null : Math.ceil(row.size / 2 ** 20),
    })),
    trials: models.map(([model, gib]) => {
      const deficitMiB = Math.max(0, Math.ceil((gib * 2 ** 30 - free) / 2 ** 20));
      const state = !confirmed.has(model)
        ? 'ABSENT'
        : active.length
          ? 'RESIDENT'
          : deficitMiB
            ? 'LOW_MEMORY'
            : 'READY';
      return { model, requiredGiB: gib, deficitMiB, state };
    }),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.length !== 2) throw Error('No arguments expected');
  const result = await capacity();
  console.log(JSON.stringify(result));
  if (!result.trials.some((row) => row.state === 'READY')) process.exitCode = 2;
}
