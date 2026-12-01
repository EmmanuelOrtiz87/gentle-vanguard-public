#!/usr/bin/env node
/**
 * Public readback — qué publicó el sync, verificado contra el remoto.
 *
 * El sync (`sync-to-public.ts`) corre el gate QA ANTES del push y nada lo
 * verifica DESPUÉS: un push que "sale con exit 0" puede haber publicado otra
 * cosa (workflows descartados por GH013, mirror con drift previo, rama con
 * protección que aceptó solo parte). Este módulo lee el árbol REAL de la rama
 * en el remoto y lo compara contra el commit local publicado:
 *
 *   1. `git ls-remote` dice qué commit sirve el remoto AHORA — no el ref local
 *      cacheado, que se puede quedar viejo sin avisar;
 *   2. si el commit difiere, se trae el árbol remoto (`git fetch` + FETCH_HEAD)
 *      y se compara archivo por archivo con `git ls-tree -r -z`;
 *   3. el resultado lleva un fingerprint (sha256 sobre `path\0blob` ordenados)
 *      que identifica EXACTAMENTE el contenido certificado — el recibo.
 *
 * El blob sha de git ya es un hash de contenido (sha1 de `blob <len>\0` + los
 * bytes), así que comparar blobs es comparar contenido byte a byte sin leer
 * cada archivo: escala a un mirror completo. Un desvío (faltante, distinto o
 * extra) NO se reporta como warning: la rama no cuenta como publicada.
 *
 * CLI (verificación a demanda de una rama ya publicada):
 *   node --import tsx src/infrastructure/public-readback.ts \
 *     --repo <checkout> --branch main --remote-url <url|path> [--json]
 */

import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { runSync } from '../core/run-command.js';

export interface GitResult {
  status: number;
  stdout: string;
  stderr: string;
}

export type GitRunner = (args: string[]) => GitResult;

export interface ReadbackMismatch {
  path: string;
  local: string;
  remote: string;
}

export interface ReadbackResult {
  ok: boolean;
  branch: string;
  localCommit: string;
  remoteCommit: string;
  /** Archivos del árbol certificado (el remoto cuando hay drift). */
  files: number;
  /** sha256 sobre `path\0blob` ordenados del árbol certificado. */
  fingerprint: string;
  missing: string[];
  extra: string[];
  mismatched: ReadbackMismatch[];
  reason: string;
}

/** Fingerprint estable del contenido: independiente del orden del map. */
export function treeFingerprint(files: Map<string, string>): string {
  const lines = [...files.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([path, blob]) => `${path}\0${blob}`);
  return createHash('sha256').update(lines.join('\n')).digest('hex');
}

/** `git ls-tree -r -z` -> path -> blob sha. Solo blobs (sin submodules). */
export function parseLsTree(stdout: string): Map<string, string> {
  const files = new Map<string, string>();
  for (const record of stdout.split('\0')) {
    if (!record) continue;
    const tab = record.indexOf('\t');
    if (tab === -1) continue;
    const meta = record.slice(0, tab).split(' ');
    if (meta[1] !== 'blob' || !meta[2]) continue;
    files.set(record.slice(tab + 1), meta[2]);
  }
  return files;
}

function parseLsRemote(stdout: string, branch: string): string | null {
  const ref = `refs/heads/${branch}`;
  for (const line of stdout.split(/\r?\n/)) {
    const [sha, name] = line.trim().split(/\s+/);
    if (sha && name === ref) return sha;
  }
  return null;
}

export interface ReadbackOptions {
  repoDir: string;
  /** URL, slug local o path del remoto — lo que acepte `git ls-remote`. */
  remoteUrl: string;
  branch: string;
  /** Inyectable para tests; por defecto `git` vía runSync (sin ventanas). */
  run?: GitRunner;
  timeoutMs?: number;
}

export function readbackPublishedTree(opts: ReadbackOptions): ReadbackResult {
  const { repoDir, remoteUrl, branch } = opts;
  const timeout = opts.timeoutMs ?? 120_000;
  const run: GitRunner =
    opts.run ??
    ((args) => {
      const r = runSync('git', args, { cwd: repoDir, timeout });
      return { status: r.status ?? 1, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
    });

  const failed = (extra: Partial<ReadbackResult>): ReadbackResult => ({
    ok: false,
    branch,
    localCommit: '',
    remoteCommit: '',
    files: 0,
    fingerprint: '',
    missing: [],
    extra: [],
    mismatched: [],
    reason: '',
    ...extra,
  });

  const head = run(['rev-parse', '--verify', 'HEAD']);
  if (head.status !== 0) {
    return failed({ reason: 'el commit local publicado no existe (rev-parse HEAD falló)' });
  }
  const localCommit = head.stdout.trim();

  const localTree = run(['ls-tree', '-r', '-z', '--full-tree', 'HEAD']);
  if (localTree.status !== 0) {
    return failed({
      localCommit,
      reason: `no se pudo leer el árbol local: ${(localTree.stderr || localTree.stdout).trim().slice(0, 300)}`,
    });
  }
  const localFiles = parseLsTree(localTree.stdout);

  const lsRemote = run(['ls-remote', remoteUrl, `refs/heads/${branch}`]);
  if (lsRemote.status !== 0) {
    return failed({
      localCommit,
      reason: `el remoto no respondió a ls-remote: ${(lsRemote.stderr || lsRemote.stdout).trim().slice(0, 300)}`,
    });
  }
  const remoteCommit = parseLsRemote(lsRemote.stdout, branch);
  if (!remoteCommit) {
    return failed({ localCommit, reason: `la rama '${branch}' no existe en el remoto` });
  }

  if (remoteCommit === localCommit) {
    return {
      ok: true,
      branch,
      localCommit,
      remoteCommit,
      files: localFiles.size,
      fingerprint: treeFingerprint(localFiles),
      missing: [],
      extra: [],
      mismatched: [],
      reason: 'el remoto sirve exactamente el commit publicado',
    };
  }

  // El commit difiere: traer el árbol remoto y comparar archivo por archivo.
  const fetch = run(['fetch', '--no-tags', remoteUrl, branch]);
  if (fetch.status !== 0) {
    return failed({
      localCommit,
      remoteCommit,
      reason: `no se pudo traer el árbol remoto: ${(fetch.stderr || fetch.stdout).trim().slice(0, 300)}`,
    });
  }
  const fetchedHead = run(['rev-parse', 'FETCH_HEAD']);
  if (fetchedHead.status !== 0) {
    return failed({ localCommit, remoteCommit, reason: 'fetch sin FETCH_HEAD utilizable' });
  }
  const remoteTree = run(['ls-tree', '-r', '-z', '--full-tree', 'FETCH_HEAD']);
  if (remoteTree.status !== 0) {
    return failed({
      localCommit,
      remoteCommit,
      reason: `no se pudo leer el árbol remoto: ${(remoteTree.stderr || remoteTree.stdout).trim().slice(0, 300)}`,
    });
  }
  const remoteFiles = parseLsTree(remoteTree.stdout);

  const missing: string[] = [];
  const mismatched: ReadbackMismatch[] = [];
  for (const [path, blob] of localFiles) {
    const remoteBlob = remoteFiles.get(path);
    if (!remoteBlob) missing.push(path);
    else if (remoteBlob !== blob) mismatched.push({ path, local: blob, remote: remoteBlob });
  }
  const extra = [...remoteFiles.keys()].filter((path) => !localFiles.has(path));

  const ok = missing.length === 0 && extra.length === 0 && mismatched.length === 0;
  return {
    ok,
    branch,
    localCommit,
    remoteCommit,
    files: ok ? localFiles.size : remoteFiles.size,
    // Con drift, el fingerprint describe lo que el remoto SIRVE hoy.
    fingerprint: treeFingerprint(ok ? localFiles : remoteFiles),
    missing,
    extra,
    mismatched,
    reason: ok
      ? 'commits distintos, contenido idéntico'
      : `drift: ${missing.length} faltante(s), ${mismatched.length} distinto(s), ${extra.length} extra(s)`,
  };
}

const MAX_LIST = 10;

/** Una línea de veredicto + detalle acotado del drift, sin emoji. */
export function formatReadback(result: ReadbackResult): string {
  const short = (sha: string): string => (sha ? sha.slice(0, 7) : '-');
  if (result.ok) {
    return (
      `[READBACK] rama '${result.branch}': OK — ${result.files} archivo(s), ` +
      `fingerprint ${result.fingerprint.slice(0, 16)}, commit ${short(result.remoteCommit)}` +
      `${result.localCommit !== result.remoteCommit ? ` (local ${short(result.localCommit)})` : ''}`
    );
  }
  const details: string[] = [];
  if (result.missing.length) {
    details.push(
      `faltan en remoto: ${result.missing.slice(0, MAX_LIST).join(', ')}` +
        (result.missing.length > MAX_LIST ? ` (+${result.missing.length - MAX_LIST})` : ''),
    );
  }
  for (const m of result.mismatched.slice(0, MAX_LIST)) {
    details.push(`${m.path} (local ${m.local.slice(0, 7)} != remoto ${m.remote.slice(0, 7)})`);
  }
  if (result.mismatched.length > MAX_LIST) {
    details.push(`... (+${result.mismatched.length - MAX_LIST} distintos)`);
  }
  if (result.extra.length) {
    details.push(
      `extra en remoto: ${result.extra.slice(0, MAX_LIST).join(', ')}` +
        (result.extra.length > MAX_LIST ? ` (+${result.extra.length - MAX_LIST})` : ''),
    );
  }
  return (
    `[READBACK] rama '${result.branch}': DRIFT — ${result.reason}; ` +
    `local ${short(result.localCommit)}, remoto ${short(result.remoteCommit)}` +
    (details.length ? `\n  ${details.join('\n  ')}` : '')
  );
}

function parseCliArgs(argv: string[]): {
  repo: string;
  branch: string;
  remoteUrl: string;
  json: boolean;
} {
  const value = (flag: string): string | undefined => {
    const at = argv.indexOf(flag);
    if (at === -1) return undefined;
    const arg = argv[at + 1];
    if (arg && !arg.startsWith('--')) return arg;
    const eq = argv.find((a) => a.startsWith(`${flag}=`));
    return eq ? eq.slice(flag.length + 1) : undefined;
  };
  return {
    repo: value('--repo') ?? process.cwd(),
    branch: value('--branch') ?? 'main',
    remoteUrl: value('--remote-url') ?? value('--remote') ?? 'origin',
    json: argv.includes('--json'),
  };
}

function main(): void {
  const { repo, branch, remoteUrl, json } = parseCliArgs(process.argv.slice(2));
  const result = readbackPublishedTree({ repoDir: repo, remoteUrl, branch });
  if (json) console.log(JSON.stringify(result, null, 2));
  else console.log(formatReadback(result));
  if (!result.ok) process.exit(1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
