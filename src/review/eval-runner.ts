#!/usr/bin/env node
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { ZodError } from 'zod';
import { readJsonOrThrow } from '../core/json-io.js';
import { evaluateObservations, suiteName, suiteSchema } from './eval-observations.js';

function reason(error: unknown): string {
  if (error instanceof ZodError)
    return `Invalid evaluation data at ${error.issues[0].path.join('.')}`;
  if (error instanceof SyntaxError) return 'Invalid JSON';
  return error instanceof Error ? error.message : String(error);
}

function run(args: string[]) {
  const { values } = parseArgs({
    args,
    options: {
      suite: { type: 'string' },
      'suite-path': { type: 'string' },
      suitePath: { type: 'string' },
      'output-dir': { type: 'string' },
      outputDir: { type: 'string' },
      observations: { type: 'string' },
      export: { type: 'boolean' },
    },
  });
  const root = process.env.GENTLE_VANGUARD_BASE_DIR || resolve(import.meta.dirname, '../..');
  const path = values['suite-path'] ?? values.suitePath;
  if (!path && !values.suite) throw new Error('Provide --suite or --suite-path');
  const file = path ?? join(root, '.eval', 'suites', suiteName.parse(values.suite) + '.json');
  const suite = suiteSchema.parse(readJsonOrThrow(file));
  if (values.suite && values.suite !== suite.name) throw new Error('Suite name mismatch');

  const start = performance.now();
  let outcome;
  try {
    if (!values.observations) throw new Error('Provide --observations <file.json>');
    outcome = evaluateObservations(
      suite,
      readJsonOrThrow(values.observations),
      readJsonOrThrow(join(root, 'config', 'eval-gates.json')),
    );
  } catch (error) {
    outcome = {
      verdict: 'NOT_VERIFIED',
      reason: reason(error),
      totalCases: suite.cases.length,
      cases: [],
    };
  }
  const timestamp = new Date().toISOString();
  const report = {
    suite: suite.name,
    version: suite.version,
    timestamp,
    duration: (performance.now() - start) / 1000,
    config: { timeout: suite.config?.timeout ?? 30, model: suite.config?.model ?? 'current' },
    ...outcome,
  };
  const tenant = process.env.GENTLE_TENANT_EVAL_DIR;
  const base =
    values['output-dir'] ||
    values.outputDir ||
    join(tenant || join(root, '.session', 'eval'), 'results');
  const dir = join(base, suite.name);
  mkdirSync(dir, { recursive: true });
  const receipt = join(dir, timestamp.replace(/[:.]/g, '-') + '-' + process.pid + '.json');
  const json = JSON.stringify(report, null, 2);
  writeFileSync(receipt, json, { flag: 'wx' });
  if (values.export) console.log(json);
  else console.log(`[EVAL] ${suite.name} ${report.verdict} · ${receipt}`);
  if ('reason' in outcome) console.error(`[EVAL] ${outcome.reason}`);
  else if (outcome.gate.alertOnFail && outcome.verdict !== 'PASS') {
    console.error(`[EVAL] Gate failed for ${suite.name}`);
  }
  if (report.verdict === 'NOT_VERIFIED') return 2;
  return report.verdict === 'FAIL' ? 1 : 0;
}

export function main(args = process.argv.slice(2)): void {
  try {
    process.exitCode = run(args);
  } catch (error) {
    const failure = { verdict: 'NOT_VERIFIED', reason: reason(error) };
    if (args.includes('--export')) console.log(JSON.stringify(failure));
    console.error(`[EVAL] ${failure.reason}`);
    process.exitCode = 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
