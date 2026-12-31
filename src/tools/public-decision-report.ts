import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { publicCases } from './public-decision-cases.js';

const variants = [
  [
    'native',
    'qwen2.5-coder:7b',
    'dae161e27b0e90dd1856c8bb3209201fd6736d8eb66298e75ed87571486f4364',
  ],
  [
    'compatible',
    'qwen2.5-coder:7b',
    'dae161e27b0e90dd1856c8bb3209201fd6736d8eb66298e75ed87571486f4364',
  ],
  ['native', 'gv72:trial', '2f215344d76b0e9480ace40840f3bf013d9be9a094031bf0626fd7da0d1eeb4f'],
] as const;

// Historical comparison only. Missing, duplicated or misattributed batches invalidate the report.
export function decisionReport(jsonl: string) {
  const receipts = jsonl
    .trim()
    .split(/\r?\n/)
    .map((line) => JSON.parse(line));
  const verified = receipts.filter((r) => r.state === 'verified');
  if (
    verified.length !== 18 ||
    receipts.some((r) => !['memory', 'started', 'verified'].includes(r.state))
  )
    throw Error('incomplete receipts');
  const routes = variants.map(([client, model, digest]) => {
    const rows = verified
      .filter((r) => r.client === client && r.model === model)
      .sort((a, b) => a.start - b.start);
    if (
      rows.length !== 6 ||
      rows.some(
        (r, i) =>
          r.start !== i * 5 ||
          r.digest !== digest ||
          !Array.isArray(r.choices) ||
          r.choices.length !== 5 ||
          r.choices.some((x: unknown) => x !== 'A' && x !== 'B'),
      )
    )
      throw Error('invalid batch');
    return { client, model, digest, choices: rows.flatMap((r) => r.choices) };
  });
  const tasks = publicCases.map(({ commit, family, reserved, answer }, i) => {
    const choices = routes.map((r) => r.choices[i] as string);
    const correct = choices.map((c) => c === answer);
    return {
      commit,
      family,
      reserved,
      answer,
      choices,
      correct,
      unanimousError: correct.every((v) => !v),
      externalFeeUSD: 0,
    };
  });
  return {
    routes: routes.map(({ client, model, digest }, i) => ({
      client,
      model,
      digest,
      correct: tasks.filter((t) => t.correct[i]).length,
      heldOut: tasks.filter((t) => t.reserved && t.correct[i]).length,
      abstentionErrors: tasks
        .filter((t) => t.family === 'abstain' && !t.correct[i])
        .map((t) => t.commit),
    })),
    tasks,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const input = [71, 72]
    .map((n) => readFileSync('.session/relevo' + n + '/results.jsonl', 'utf8').trim())
    .join('\n');
  console.log(JSON.stringify(decisionReport(input), null, 2));
}
