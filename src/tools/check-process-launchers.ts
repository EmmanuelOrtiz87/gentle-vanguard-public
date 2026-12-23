#!/usr/bin/env node

/**
 * Process launcher audit for Windows ghost-console regressions.
 *
 * Production code may launch a child only with windowsHide:true. The shared
 * run-command wrapper is preferred, but direct child_process calls remain
 * valid for integrations that need streaming or platform-specific behavior.
 *
 * 2026-12-22: la auditoría anterior usaba una ventana de 10k caracteres y un
 * bypass por archivo (`spawnOpts|base`), no veía `exec`/`execSync` y descontaba
 * comentarios sin ignorar strings. Ahora enmascara strings/comentarios y
 * empareja cada llamada real (paréntesis/llaves balanceados).
 */

import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export type SpawnApi =
  'spawn' | 'spawnSync' | 'execFile' | 'execFileSync' | 'fork' | 'exec' | 'execSync';

export type FindingReason = 'missing-windowsHide' | 'explicit-windowsHide-false';

export type SpawnFinding = {
  line: number;
  offset: number;
  api: SpawnApi;
  call: string;
  reason: FindingReason;
};

type AuditFinding = SpawnFinding & { file: string };

const SPAWN_APIS = new Set([
  'spawn',
  'spawnSync',
  'execFile',
  'execFileSync',
  'fork',
  'exec',
  'execSync',
]);
const HIDDEN_OPTION_RE = /\bwindowsHide\s*:\s*true\b/;
const EXPLICIT_FALSE_RE = /\bwindowsHide\s*:\s*false\b/;
const ROOT = resolve(import.meta.dirname, '..', '..');
const BASELINE_FILE = join(ROOT, 'config', 'process-launcher-baseline.json');
const SCAN_DIRS = ['src', 'apps', 'scripts', 'tests', 'tools'];
const EXCLUDED = new Set([
  'node_modules',
  '.git',
  '.runtime',
  '.session',
  'dist',
  'build',
  '.next',
  '.turbo',
  'coverage',
]);

/** Reemplaza comentarios y literales string/template por espacios (misma longitud). */
export function maskNonCode(source: string): string {
  const out = source.split('');
  const n = source.length;
  const blank = (from: number, to: number): void => {
    for (let k = from; k < to; k++) if (out[k] !== '\n' && out[k] !== '\r') out[k] = ' ';
  };
  let i = 0;
  while (i < n) {
    const c = source[i];
    const next = source[i + 1];
    if (c === '/' && next === '/') {
      const start = i;
      while (i < n && source[i] !== '\n') i++;
      blank(start, i);
      continue;
    }
    if (c === '/' && next === '*') {
      const start = i;
      i += 2;
      while (i < n && !(source[i] === '*' && source[i + 1] === '/')) i++;
      i = Math.min(n, i + 2);
      blank(start, i);
      continue;
    }
    if (c === "'" || c === '"' || c === '`') {
      const quote = c;
      const start = i;
      i++;
      while (i < n) {
        if (source[i] === '\\') {
          i += 2;
          continue;
        }
        if (source[i] === quote) {
          i++;
          break;
        }
        if (quote !== '`' && source[i] === '\n') break;
        i++;
      }
      blank(start, i);
      continue;
    }
    i++;
  }
  return out.join('');
}

function matchBalanced(masked: string, open: number, left: string, right: string): number {
  let depth = 0;
  for (let i = open; i < masked.length; i++) {
    if (masked[i] === left) depth++;
    else if (masked[i] === right) {
      depth--;
      if (depth <= 0) return depth === 0 ? i : -1;
    }
  }
  return -1;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function identifierDeclaresHiddenOptions(
  masked: string,
  identifier: string,
  seen = new Set<string>(),
): boolean {
  if (seen.has(identifier)) return false;
  seen.add(identifier);
  const declRe = new RegExp(`\\b(?:const|let|var)\\s+${escapeRegExp(identifier)}\\b`, 'g');
  for (const match of masked.matchAll(declRe)) {
    const afterName = match.index! + match[0].length;
    const eq = masked.indexOf('=', afterName);
    if (eq === -1) continue;
    const between = masked.slice(afterName, eq);
    if (/[;{}()]/.test(between)) continue;
    let cursor = eq + 1;
    while (cursor < masked.length && /\s/.test(masked[cursor])) cursor++;
    if (masked[cursor] !== '{') continue;
    const close = matchBalanced(masked, cursor, '{', '}');
    if (close === -1) continue;
    const literal = masked.slice(cursor, close + 1);
    if (HIDDEN_OPTION_RE.test(literal)) return true;
    for (const spread of literal.matchAll(/\.\.\.\s*\(?\s*([A-Za-z_$][\w$]*)/g)) {
      if (identifierDeclaresHiddenOptions(masked, spread[1], seen)) return true;
    }
  }
  return false;
}

function topLevelArguments(args: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < args.length; i++) {
    const c = args[i];
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') depth--;
    else if (c === ',' && depth === 0) {
      out.push(args.slice(start, i).trim());
      start = i + 1;
    }
  }
  const tail = args.slice(start).trim();
  if (tail) out.push(tail);
  return out;
}

/**
 * Encuentra llamadas reales a child_process sin windowsHide:true. Puro:
 * ignora strings, templates, comentarios, métodos `.exec(` y declaraciones.
 */
export function findUnhiddenSpawnCalls(source: string): SpawnFinding[] {
  const masked = maskNonCode(source);
  const findings: SpawnFinding[] = [];
  const identRe = /[A-Za-z_$][\w$]*/g;
  let match: RegExpExecArray | null;
  while ((match = identRe.exec(masked)) !== null) {
    const api = match[0];
    if (!SPAWN_APIS.has(api)) continue;
    const nameStart = match.index;
    let prev = nameStart - 1;
    while (prev >= 0 && /\s/.test(masked[prev])) prev--;
    const prevChar = prev >= 0 ? masked[prev] : '';
    if (prevChar === '.' || prevChar === '#') continue;
    const beforeWord = /([A-Za-z_$][\w$]*)\s*$/.exec(
      masked.slice(0, nameStart).replace(/\s+$/, ''),
    );
    if (beforeWord && beforeWord[1] === 'function') continue;
    let cursor = nameStart + api.length;
    while (cursor < masked.length && /\s/.test(masked[cursor])) cursor++;
    if (masked[cursor] !== '(') continue;
    const close = matchBalanced(masked, cursor, '(', ')');
    if (close === -1) continue;
    let after = close + 1;
    while (after < masked.length && /\s/.test(masked[after])) after++;
    if (masked[after] === '{') continue; // definición de método
    const callMasked = masked.slice(nameStart, close + 1);
    if (HIDDEN_OPTION_RE.test(callMasked)) continue;
    const argsMasked = masked.slice(cursor + 1, close);
    const identifiers = new Set<string>();
    for (const arg of topLevelArguments(argsMasked)) {
      if (/^[A-Za-z_$][\w$]*$/.test(arg)) identifiers.add(arg);
    }
    for (const spread of argsMasked.matchAll(/\.\.\.\s*([A-Za-z_$][\w$]*)/g))
      identifiers.add(spread[1]);
    const usesHiddenOptions = [...identifiers].some((id) =>
      identifierDeclaresHiddenOptions(masked, id),
    );
    if (usesHiddenOptions) continue;
    const line = source.slice(0, nameStart).split(/\r?\n/).length;
    findings.push({
      line,
      offset: nameStart,
      api: api as SpawnApi,
      call: source
        .slice(nameStart, close + 1)
        .replace(/\s+/g, ' ')
        .slice(0, 180),
      reason: EXPLICIT_FALSE_RE.test(callMasked)
        ? 'explicit-windowsHide-false'
        : 'missing-windowsHide',
    });
  }
  identRe.lastIndex = 0;
  return findings;
}

function* files(dir: string): Generator<string> {
  let entries: import('fs').Dirent[];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (EXCLUDED.has(entry.name)) continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* files(path);
    else if (/\.(?:ts|mts|cts|js|mjs|cjs)$/.test(entry.name)) yield path;
  }
}

function auditFile(file: string): AuditFinding[] {
  const relativeFile = relative(ROOT, file).replace(/\\/g, '/');
  if (relativeFile.includes('/data/') || /(?:^|\/)run-command\.(?:ts|js|mjs)$/.test(relativeFile))
    return [];
  const source = readFileSync(file, 'utf8');
  return findUnhiddenSpawnCalls(source).map((finding) => ({ file: relativeFile, ...finding }));
}

function main(): void {
  const findings = SCAN_DIRS.flatMap((dir) => [...files(join(ROOT, dir))].flatMap(auditFile));
  const json = process.argv.includes('--json');
  const report = {
    generatedAt: new Date().toISOString(),
    scanned: SCAN_DIRS,
    total: findings.length,
    findings,
  };
  if (json) console.log(JSON.stringify(report, null, 2));
  else {
    console.log('\n=== Process Launcher Audit ===');
    console.log(`Scanned: ${SCAN_DIRS.join(', ')} | findings: ${findings.length}`);
    for (const finding of findings) {
      console.log(`  ${finding.reason}: ${finding.file}:${finding.line} ${finding.api}()`);
      console.log(`    ${finding.call}`);
    }
  }
  if (process.argv.includes('--ratchet')) {
    const baseline = JSON.parse(readFileSync(BASELINE_FILE, 'utf8')) as { maxFindings: number };
    const regressed = findings.length > baseline.maxFindings;
    console.log(
      `Ratchet: ${findings.length}/${baseline.maxFindings} findings${regressed ? ' (REGRESSION)' : ' (no regression)'}`,
    );
    process.exitCode = regressed ? 1 : 0;
  } else {
    process.exitCode = findings.length === 0 ? 0 : 1;
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) main();
