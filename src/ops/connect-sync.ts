#!/usr/bin/env node

/**
 * connect-sync.ts — Sincronización verificada del repositorio independiente GV-Connect.
 *
 * Envuelve `apps/vanguard-connect/scripts/package-installer.ts --repository` con:
 *   1. Exportación a staging temporal (limpiada al terminar).
 *   2. Verificación anti-fugas en `README.md`, `INSTALL.md` y `docs/*.md` del bundle.
 *   3. Ejecución de `scripts/standalone.test.mjs` sobre el bundle exportado ANTES de tocar destino.
 *   4. Comparación byte-a-byte (SHA-256) contra `../GV-Connect` (o `--target <dir>`).
 *   5. En modo `--apply`: valida rama `main` y árbol limpio en destino, sincroniza altas/cambios/bajas
 *      sin tocar `.git`, `.runtime` ni `node_modules`, y crea un commit local. Nunca hace `git push`.
 *
 * Uso:
 *   node --import tsx src/ops/connect-sync.ts             # dry-run (--check)
 *   node --import tsx src/ops/connect-sync.ts --check --json
 *   node --import tsx src/ops/connect-sync.ts --apply
 */

import { createHash } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runNpxTsxSync, runSync } from '../core/run-command.js';

export interface DirectoryDiff {
  added: string[];
  modified: string[];
  removed: string[];
  unchanged: number;
}

export interface ConnectSyncOptions {
  stackRoot?: string;
  targetDir?: string;
  apply?: boolean;
  commitMessage?: string;
  skipStandaloneTests?: boolean;
}

export interface ConnectSyncResult {
  mode: 'check' | 'apply';
  targetDir: string;
  archiveSha256: string;
  leaks: string[];
  standaloneTestsPassed: boolean;
  diff: DirectoryDiff;
  applied: boolean;
  commitHash: string | null;
}

const IGNORED_TOP_DIRS = new Set(['.git', '.runtime', 'node_modules']);
const PRESERVED_TARGET_FILES = new Set(['package-lock.json']);

const BUNDLE_LEAK_PATTERNS: ReadonlyArray<{ label: string; pattern: RegExp }> = [
  { label: 'Command Center', pattern: /\bCommand\s+Center\b/ },
  { label: 'workspace GV', pattern: /\bworkspace\s+GV\b/i },
  { label: '../../rules/', pattern: /\.\.\/\.\.\/rules\// },
  { label: 'apps/vanguard-connect', pattern: /\bapps\/vanguard-connect\b/ },
  { label: 'cd apps/', pattern: /\bcd\s+apps\// },
];

function sha256File(absPath: string): string {
  return createHash('sha256').update(readFileSync(absPath)).digest('hex');
}

export function listRelativeFiles(
  rootDir: string,
  ignoreTopDirs: ReadonlySet<string> = IGNORED_TOP_DIRS,
): string[] {
  const results: string[] = [];

  function walk(currentAbs: string, prefix: string): void {
    const entries = readdirSync(currentAbs, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name),
    );
    for (const entry of entries) {
      if (!prefix && ignoreTopDirs.has(entry.name)) continue;
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      const abs = join(currentAbs, entry.name);
      if (entry.isDirectory()) {
        walk(abs, rel);
      } else if (entry.isFile()) {
        results.push(rel);
      }
    }
  }

  if (existsSync(rootDir)) {
    walk(rootDir, '');
  }
  return results;
}

export function diffDirectories(sourceDir: string, targetDir: string): DirectoryDiff {
  const sourceFiles = listRelativeFiles(sourceDir);
  const targetFiles = listRelativeFiles(targetDir);
  const sourceSet = new Set(sourceFiles);
  const targetSet = new Set(targetFiles);

  const added: string[] = [];
  const modified: string[] = [];
  const removed: string[] = [];
  let unchanged = 0;

  for (const rel of sourceFiles) {
    if (!targetSet.has(rel)) {
      added.push(rel);
    } else if (sha256File(join(sourceDir, rel)) !== sha256File(join(targetDir, rel))) {
      modified.push(rel);
    } else {
      unchanged += 1;
    }
  }

  for (const rel of targetFiles) {
    if (!sourceSet.has(rel) && !PRESERVED_TARGET_FILES.has(rel)) {
      removed.push(rel);
    }
  }

  return { added, modified, removed, unchanged };
}

export function checkExportLeaks(bundleDir: string): string[] {
  const findings: string[] = [];
  const files = listRelativeFiles(bundleDir).filter((rel) => rel.endsWith('.md'));

  for (const rel of files) {
    const content = readFileSync(join(bundleDir, rel), 'utf-8');
    for (const { label, pattern } of BUNDLE_LEAK_PATTERNS) {
      if (pattern.test(content)) {
        findings.push(`${rel}: contiene referencia interna "${label}"`);
      }
    }
  }

  return findings;
}

function pruneEmptyParentDirs(startDir: string, stopAtRoot: string): void {
  let current = resolve(startDir);
  const boundary = resolve(stopAtRoot);
  while (current !== boundary && current.startsWith(boundary)) {
    if (!existsSync(current)) break;
    const entries = readdirSync(current);
    if (entries.length > 0) break;
    rmSync(current, { recursive: true, force: true });
    current = dirname(current);
  }
}

export function syncTree(sourceDir: string, targetDir: string, diff: DirectoryDiff): void {
  for (const rel of [...diff.added, ...diff.modified]) {
    const src = join(sourceDir, rel);
    const dst = join(targetDir, rel);
    mkdirSync(dirname(dst), { recursive: true });
    copyFileSync(src, dst);
  }

  for (const rel of diff.removed) {
    const dst = join(targetDir, rel);
    if (existsSync(dst)) {
      rmSync(dst, { force: true });
      pruneEmptyParentDirs(dirname(dst), targetDir);
    }
  }
}

function parseExporterOutput(stdout: string): { archive: string; sha256: string } {
  const lines = stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const candidate = lines[i] ?? '';
    if (!candidate.startsWith('{')) continue;
    const parsed = JSON.parse(candidate) as { archive?: unknown; sha256?: unknown };
    if (typeof parsed.archive === 'string' && typeof parsed.sha256 === 'string') {
      return { archive: parsed.archive, sha256: parsed.sha256 };
    }
  }
  throw new Error(
    `No se pudo leer la salida JSON de package-installer.ts: ${stdout.slice(0, 300)}`,
  );
}

function assertCleanGitMain(targetDir: string): void {
  if (!existsSync(join(targetDir, '.git'))) {
    throw new Error(`El destino no es un repositorio Git: ${targetDir}`);
  }

  const branchRes = runSync('git', ['-C', targetDir, 'rev-parse', '--abbrev-ref', 'HEAD']);
  if (branchRes.status !== 0) {
    throw new Error(`No se pudo consultar la rama en ${targetDir}: ${branchRes.stderr.trim()}`);
  }
  const branch = branchRes.stdout.trim();
  if (branch !== 'main') {
    throw new Error(`El repositorio destino debe estar en rama "main" (actual: "${branch}").`);
  }

  const statusRes = runSync('git', ['-C', targetDir, 'status', '--porcelain']);
  if (statusRes.status !== 0) {
    throw new Error(`No se pudo consultar git status en ${targetDir}: ${statusRes.stderr.trim()}`);
  }
  if (statusRes.stdout.trim().length > 0) {
    throw new Error(
      `El repositorio destino tiene cambios sin confirmar; limpialo antes de ejecutar --apply:\n${statusRes.stdout.trim()}`,
    );
  }
}

export function runConnectSync(options: ConnectSyncOptions = {}): ConnectSyncResult {
  const stackRoot = resolve(options.stackRoot ?? process.cwd());
  const targetDir = resolve(options.targetDir ?? resolve(stackRoot, '..', 'GV-Connect'));
  const mode: 'check' | 'apply' = options.apply ? 'apply' : 'check';

  if (!existsSync(targetDir) || !statSync(targetDir).isDirectory()) {
    throw new Error(`No existe el repositorio destino de GV-Connect en: ${targetDir}`);
  }

  const exporter = runNpxTsxSync(
    'apps/vanguard-connect/scripts/package-installer.ts',
    ['--repository'],
    { cwd: stackRoot, maxBuffer: 8 * 1024 * 1024 },
  );
  if (exporter.status !== 0) {
    throw new Error(
      `Falló package-installer.ts --repository (exit ${exporter.status}): ${exporter.stderr || exporter.stdout}`,
    );
  }

  const { archive, sha256 } = parseExporterOutput(exporter.stdout);
  const stagingRoot = dirname(archive);
  const bundleDir = join(stagingRoot, 'gv-connect');

  try {
    const leaks = checkExportLeaks(bundleDir);
    if (leaks.length > 0) {
      throw new Error(`Fugas internas detectadas en el bundle exportado:\n- ${leaks.join('\n- ')}`);
    }

    let standaloneTestsPassed = true;
    if (!options.skipStandaloneTests) {
      const testRes = runSync(process.execPath, ['--test', 'scripts/standalone.test.mjs'], {
        cwd: bundleDir,
        maxBuffer: 4 * 1024 * 1024,
      });
      if (testRes.status !== 0) {
        standaloneTestsPassed = false;
        throw new Error(
          `Falló standalone.test.mjs en el bundle exportado:\n${testRes.stderr || testRes.stdout}`,
        );
      }
    }

    const diff = diffDirectories(bundleDir, targetDir);
    const hasChanges = diff.added.length + diff.modified.length + diff.removed.length > 0;

    if (mode === 'check' || !hasChanges) {
      return {
        mode,
        targetDir,
        archiveSha256: sha256,
        leaks,
        standaloneTestsPassed,
        diff,
        applied: false,
        commitHash: null,
      };
    }

    assertCleanGitMain(targetDir);
    syncTree(bundleDir, targetDir, diff);

    const addRes = runSync('git', ['-C', targetDir, 'add', '-A']);
    if (addRes.status !== 0) {
      throw new Error(`Falló git add en ${targetDir}: ${addRes.stderr.trim()}`);
    }

    const message =
      options.commitMessage ?? 'chore(connect): sincronizar paquete y documentación standalone';
    const commitRes = runSync('git', ['-C', targetDir, 'commit', '-m', message]);
    if (commitRes.status !== 0) {
      throw new Error(`Falló git commit en ${targetDir}: ${commitRes.stderr.trim()}`);
    }

    const revRes = runSync('git', ['-C', targetDir, 'rev-parse', '--short', 'HEAD']);
    const commitHash = revRes.status === 0 ? revRes.stdout.trim() : null;

    return {
      mode,
      targetDir,
      archiveSha256: sha256,
      leaks,
      standaloneTestsPassed,
      diff,
      applied: true,
      commitHash,
    };
  } finally {
    rmSync(stagingRoot, { recursive: true, force: true });
  }
}

function readArgValue(argv: string[], flag: string): string | undefined {
  const idx = argv.indexOf(flag);
  if (idx < 0 || idx + 1 >= argv.length) return undefined;
  return argv[idx + 1];
}

function main(): void {
  const argv = process.argv.slice(2);
  const apply = argv.includes('--apply');
  const asJson = argv.includes('--json');
  const skipStandaloneTests = argv.includes('--skip-tests');
  const targetDir = readArgValue(argv, '--target');
  const commitMessage = readArgValue(argv, '--message');

  const result = runConnectSync({
    apply,
    targetDir,
    commitMessage,
    skipStandaloneTests,
  });

  if (asJson) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  const { added, modified, removed, unchanged } = result.diff;
  console.log(`[connect:sync] modo=${result.mode} destino=${result.targetDir}`);
  console.log(
    `  bundle sha256=${result.archiveSha256.slice(0, 16)}… · pruebas=${result.standaloneTestsPassed ? 'PASS' : 'FAIL'} · fugas=${result.leaks.length}`,
  );
  console.log(
    `  diff: +${added.length} agregados · ~${modified.length} modificados · -${removed.length} eliminados · =${unchanged} sin cambios`,
  );
  for (const rel of added) console.log(`    + ${rel}`);
  for (const rel of modified) console.log(`    ~ ${rel}`);
  for (const rel of removed) console.log(`    - ${rel}`);

  if (result.applied && result.commitHash) {
    console.log(
      `  commit local creado: ${result.commitHash} (sin push automático; revisá con git -C "${result.targetDir}" show --stat)`,
    );
  } else if (apply) {
    console.log('  sin diferencias: el repositorio ya está sincronizado.');
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main();
}
