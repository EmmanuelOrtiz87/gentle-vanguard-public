#!/usr/bin/env node
/**
 * harness-rules-audit.ts — Inventario de que reglas del stack son medibles.
 *
 * El bucle solo puede medir el cumplimiento de una regla que dice QUE TOKEN
 * LITERAL escribir. Esta auditoria (estatica, sin modelo) dice que parte de la
 * superficie es medible hoy y que parte es discurso.
 *
 *   npx tsx src/tools/harness-rules-audit.ts [--json] [--limit N]
 */

import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { GV_SURFACE, readSurfaceTree } from '../core/harness-surface.js';
import { readJsonOrThrow } from '../core/json-io.js';
import { loadGateCatalogue, loadLedger } from './declaration-audit.js';
import {
  auditContext,
  auditRules,
  renderRulesAudit,
  reviewInstructions,
} from '../eval/rules-audit.js';

const ROOT = resolve(import.meta.dirname ?? '.', '..', '..');

function arg(name: string): string | undefined {
  const args = process.argv.slice(2);
  const index = args.indexOf(`--${name}`);
  if (index === -1) return undefined;
  const value = args[index + 1];
  return value && !value.startsWith('--') ? value : undefined;
}

if (process.argv.includes('--context')) {
  const tree: Record<string, string> = {};
  for (const path of GV_SURFACE.alwaysOn) {
    const file = resolve(ROOT, path);
    if (existsSync(file)) tree[path] = readFileSync(file, 'utf8');
  }
  const ledger = loadLedger(ROOT);
  const executors = new Map(ledger.gates.map((g) => [g.id, g.executor]));
  const gates = new Map(
    loadGateCatalogue(ROOT).map((g) => [
      g.id,
      { enforced: g.enforced, executor: executors.get(g.id) },
    ]),
  );
  const { scripts } = readJsonOrThrow<{ scripts: Record<string, string> }>(
    resolve(ROOT, 'package.json'),
  );
  const review = reviewInstructions(tree, {
    scripts: new Set(Object.keys(scripts)),
    exists: (path) => existsSync(resolve(ROOT, path)),
    gates,
  });
  const report = { ...auditContext(tree, GV_SURFACE.alwaysOn), review };
  if (process.argv.includes('--json')) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(`Contexto permanente declarado ≈ ${report.tokens} tokens (caracteres/4, LF)`);
    for (const row of report.sections)
      console.log(`${row.tokens}\t${row.path}:${row.line} ${row.title}`);
    console.log(`Bloques repetidos de 100+ caracteres: ${report.duplicates.length}`);
    for (const group of report.duplicates) console.log(group.join(' / '));
    for (const item of report.review)
      console.log(`[${item.kind}] ${item.at} ${item.subject} ${item.previous ?? ''}`.trim());
    for (const path of report.missing) console.error(`Falta contenido en ${path}`);
  }
  process.exitCode = report.missing.length ? 1 : 0;
} else {
  const tree = readSurfaceTree(GV_SURFACE, ROOT);
  const audit = auditRules(tree);

  if (process.argv.includes('--json')) {
    process.stdout.write(`${JSON.stringify(audit, null, 2)}\n`);
  } else {
    process.stdout.write(`${renderRulesAudit(audit)}\n`);
  }

  const limit = Number(arg('limit') ?? '0');
  if (limit > 0 && audit.unmeasurable.length > limit) {
    process.stderr.write(
      `\n(${audit.unmeasurable.length} reglas con obligacion sin token literal; usa --json para el detalle)\n`,
    );
  }

  // El auditor no falla: es un inventario, no un gate. El gate es el doctor.
}
