#!/usr/bin/env node
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  renameSync,
  writeFileSync,
} from 'fs';
import { dirname, join, resolve } from 'path';
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'url';
import { createHash, randomUUID } from 'crypto';
import { runNpxTsxSync } from '../core/run-command.js';
import { readJsonOrNull, readJsonOrThrow } from '../core/json-io.js';

export interface CheckpointManifestFile {
  path: string;
  size: number;
  sha256: string;
}

export interface CheckpointManifest {
  checkpointId: string;
  createdAt: string;
  label?: string;
  files: CheckpointManifestFile[];
  totalSize: number;
  totalSizeFormatted: string;
  count: number;
  sessionId?: string;
}

export interface CheckpointSummary {
  id: string;
  createdAt: string;
  label?: string;
  count: number;
  size: string;
}

export interface VerificationResult {
  checkpointId: string;
  status: 'INTACT' | 'CORRUPTED' | 'PARTIAL';
  valid: number;
  invalid: number;
  missing: number;
}

export interface RestoreResult extends VerificationResult {
  restored: number;
  durationMs: number;
}

export interface StartupCheckpointPhaseResult {
  ok: boolean;
  stdout: string;
  diagnostic?: string;
}

export interface StartupCheckpointResult {
  creation: StartupCheckpointPhaseResult;
  retention: StartupCheckpointPhaseResult | null;
}

function runCheckpointPhase(
  root: string,
  args: string[],
  execute: typeof runNpxTsxSync,
): StartupCheckpointPhaseResult {
  try {
    const result = execute(fileURLToPath(import.meta.url), args, {
      cwd: root,
      timeout: args[0] === 'create' ? 90_000 : 30_000,
      maxBuffer: 16 * 1024 * 1024,
    });
    // The existing prune CLI reports per-directory failures on stderr, even at exit zero.
    const partial = args[0] === 'prune' && result.stderr.includes('[CHECKPOINT] Failed to prune ');
    if (result.status !== 0 || result.error || partial) {
      const reason =
        result.error?.message ??
        (partial ? 'checkpoint retention incomplete' : `checkpoint exited ${result.status}`);
      return {
        ok: false,
        stdout: result.stdout,
        diagnostic: `${reason}; ${result.stderr.trim().slice(-800)}`,
      };
    }
    return { ok: true, stdout: result.stdout };
  } catch (error) {
    return {
      ok: false,
      stdout: '',
      diagnostic: (error instanceof Error ? error.message : String(error)).slice(-800),
    };
  }
}

/** The close orchestrator already has a separate retention phase. */
export function runCheckpointCreation(
  root: string,
  label: string,
  execute: typeof runNpxTsxSync = runNpxTsxSync,
): StartupCheckpointPhaseResult {
  return runCheckpointPhase(root, ['create', '--label', label, '--no-prune'], execute);
}

/** Owner-approved separate budgets: retention cannot invalidate a completed creation. */
export function runStartupCheckpoint(
  root: string,
  label: string,
  execute: typeof runNpxTsxSync = runNpxTsxSync,
): StartupCheckpointResult {
  const creation = runCheckpointCreation(root, label, execute);
  return {
    creation,
    retention: creation.ok ? runCheckpointPhase(root, ['prune', '3'], execute) : null,
  };
}

function normalizeRoot(root: string): string {
  return resolve(root);
}

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

function computeFileHash(filePath: string): string {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex');
}

function ensureDir(dirPath: string): void {
  mkdirSync(dirPath, { recursive: true });
}

function getSessionRoot(root: string): string {
  return join(root, '.session');
}

function getCheckpointDir(root: string): string {
  return join(getSessionRoot(root), 'checkpoints');
}

function getManifestDir(root: string): string {
  return join(getSessionRoot(root), 'manifests');
}

function getManifestPath(root: string, checkpointId: string): string {
  return join(getManifestDir(root), `${checkpointId}.json`);
}

// Checkpoints protect operational session state. Downloaded repos and dated
// evolution evidence remain at their original paths; they are not session state.
const EXCLUDED_DIRS = new Set([
  'checkpoints',
  'manifests',
  'snapshots',
  'traces',
  'tracing',
  'external-repos',
]);
// Only these top-level telemetry archives are outside session recovery scope.
// A user's nested artifacts/health directory must still be protected.
const TELEMETRY_DIRS = new Set(['live-metrics', 'contract-results', 'health']);

function collectSessionFiles(dirPath: string, maxDepth: number = 6, topLevel = true): string[] {
  const files: string[] = [];
  if (maxDepth <= 0) return files;
  let entries;
  try {
    entries = readdirSync(dirPath, { withFileTypes: true });
  } catch {
    return files;
  }
  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (EXCLUDED_DIRS.has(entry.name) || /^evolution-\d{4}-\d{2}-\d{2}$/.test(entry.name))
        continue;
      if (topLevel && TELEMETRY_DIRS.has(entry.name)) continue;
      files.push(...collectSessionFiles(join(dirPath, entry.name), maxDepth - 1, false));
    } else if (entry.isFile()) {
      files.push(join(dirPath, entry.name));
    }
  }
  return files;
}

/** A reservation or broken manifest must never consume a retention slot.
 * File integrity remains a separate, explicit verifyCheckpoint operation. */
export function hasCheckpointManifest(root: string, id: string): boolean {
  const manifest = readJsonOrNull<CheckpointManifest>(getManifestPath(root, id));
  if (
    !manifest ||
    manifest.checkpointId !== id ||
    typeof manifest.createdAt !== 'string' ||
    !Number.isFinite(Date.parse(manifest.createdAt)) ||
    !Array.isArray(manifest.files) ||
    manifest.files.length !== manifest.count
  )
    return false;
  let size = 0;
  const paths = new Set<string>();
  for (const file of manifest.files) {
    if (
      !file ||
      typeof file.path !== 'string' ||
      !file.path ||
      paths.has(file.path) ||
      /^(?:[a-z]:|[\\/])|(?:^|[\\/])\.\.?(?:[\\/]|$)/i.test(file.path) ||
      !Number.isSafeInteger(file.size) ||
      file.size < 0 ||
      typeof file.sha256 !== 'string' ||
      !/^[a-f0-9]{64}$/i.test(file.sha256)
    )
      return false;
    paths.add(file.path);
    size += file.size;
  }
  return size === manifest.totalSize;
}

export function pruneCheckpoints(rootInput: string, keepCount: number = 3): string[] {
  const root = normalizeRoot(rootInput);
  const checkpointDir = getCheckpointDir(root);
  if (!existsSync(checkpointDir)) return [];

  const checkpoints = readdirSync(checkpointDir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && hasCheckpointManifest(root, e.name))
    .sort((a, b) => b.name.localeCompare(a.name));

  const pruned: string[] = [];
  for (let i = keepCount; i < checkpoints.length; i++) {
    const dir = join(checkpointDir, checkpoints[i].name);
    const manifest = join(getManifestDir(root), `${checkpoints[i].name}.json`);
    try {
      rmSync(dir, { recursive: true, force: true });
      if (existsSync(manifest)) rmSync(manifest, { force: true });
      pruned.push(checkpoints[i].name);
    } catch {
      console.warn(`[CHECKPOINT] Failed to prune ${checkpoints[i].name}`);
    }
  }
  return pruned;
}

interface CreationOptions {
  checkpointId?: string;
  label?: string;
  prune?: boolean;
  progress?: (message: string) => void;
}

function prepareCheckpoint(rootInput: string, options: CreationOptions) {
  const started = performance.now();
  const progress = (phase: string): void =>
    options.progress?.(
      `[CHECKPOINT] ${phase} elapsedMs=${Math.round(performance.now() - started)}`,
    );
  const root = normalizeRoot(rootInput);
  const sessionDir = getSessionRoot(root);
  const checkpointDir = getCheckpointDir(root);
  const manifestDir = getManifestDir(root);
  const checkpointId =
    options.checkpointId ??
    `ckpt-${new Date()
      .toISOString()
      .replace(/[^0-9]/g, '')
      .slice(0, 17)}-${randomUUID().slice(0, 8)}`;
  const targetDir = join(checkpointDir, checkpointId);

  progress('reserve:start');
  ensureDir(checkpointDir);
  // Atomic reservation: concurrent creators must never replace a recovery point.
  mkdirSync(targetDir);
  ensureDir(manifestDir);

  // The reserved target is private to this creation. Siblings share parents:
  // ensure each destination directory once instead of issuing mkdir per file.
  const preparedDirectories = new Set([targetDir]);

  progress('scan:start');
  const items = collectSessionFiles(sessionDir);
  progress(`copy:start files=${items.length}`);

  const jobs = items.map((itemPath) => {
    const relativePath = itemPath.slice(sessionDir.length + 1);
    const destPath = join(targetDir, relativePath);
    const parent = dirname(destPath);
    if (!preparedDirectories.has(parent)) {
      ensureDir(parent);
      preparedDirectories.add(parent);
    }
    return { itemPath, destPath, relativePath };
  });

  function finish(files: CheckpointManifestFile[]): CheckpointManifest {
    const totalSize = files.reduce((sum, file) => sum + file.size, 0);
    const manifest: CheckpointManifest = {
      checkpointId,
      createdAt: new Date().toISOString(),
      label: options.label,
      files,
      totalSize,
      totalSizeFormatted: formatBytes(totalSize),
      count: files.length,
      sessionId: process.env.SESSION_ID,
    };

    progress('manifest:start');
    writeFileSync(getManifestPath(root, checkpointId), JSON.stringify(manifest, null, 2), 'utf8');

    progress(options.prune === false ? 'prune:skipped' : 'prune:start');
    const pruned = options.prune === false ? [] : pruneCheckpoints(root, 3);
    if (pruned.length > 0) {
      console.warn(`[CHECKPOINT] Pruned ${pruned.length} old checkpoint(s): ${pruned.join(', ')}`);
    }

    progress('complete');
    return manifest;
  }
  return { jobs, finish };
}

function describeCopy(path: string, content: Buffer): CheckpointManifestFile {
  return { path, size: content.length, sha256: createHash('sha256').update(content).digest('hex') };
}

export function createCheckpoint(
  rootInput: string,
  options: CreationOptions = {},
): CheckpointManifest {
  const { jobs, finish } = prepareCheckpoint(rootInput, options);
  return finish(
    jobs.map(({ itemPath, destPath, relativePath }) => {
      const content = readFileSync(itemPath);
      writeFileSync(destPath, content);
      return describeCopy(relativePath, content);
    }),
  );
}

/** One reservation, at most four files in flight. Drain writes before reporting failure. */
export async function createCheckpointAsync(rootInput: string, options: CreationOptions = {}) {
  const { jobs, finish } = prepareCheckpoint(rootInput, options);
  const files = new Array<CheckpointManifestFile>(jobs.length);
  let next = 0;
  async function worker() {
    try {
      while (next < jobs.length) {
        const index = next++;
        const { itemPath, destPath, relativePath } = jobs[index];
        const content = await readFile(itemPath);
        await writeFile(destPath, content);
        files[index] = describeCopy(relativePath, content);
      }
    } catch (error) {
      next = jobs.length;
      throw error;
    }
  }
  const results = await Promise.allSettled(Array.from({ length: 4 }, worker));
  for (const result of results) if (result.status === 'rejected') throw result.reason;
  return finish(files);
}

export function listCheckpoints(rootInput: string): CheckpointSummary[] {
  const root = normalizeRoot(rootInput);
  const checkpointDir = getCheckpointDir(root);
  if (!existsSync(checkpointDir)) return [];

  return readdirSync(checkpointDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort((a, b) => b.localeCompare(a))
    .map((checkpointId) => {
      const manifestPath = getManifestPath(root, checkpointId);
      let manifest: CheckpointManifest | null = null;
      if (existsSync(manifestPath)) {
        try {
          manifest = readJsonOrThrow<CheckpointManifest>(manifestPath);
        } catch {
          console.warn(`[CHECKPOINT] Skipping corrupt manifest: ${checkpointId}`);
        }
      }
      return {
        id: checkpointId,
        createdAt: manifest?.createdAt ?? '',
        label: manifest?.label,
        count: manifest?.count ?? 0,
        size: manifest?.totalSizeFormatted ?? 'N/A',
      };
    });
}

export function verifyCheckpoint(rootInput: string, checkpointId: string): VerificationResult {
  const root = normalizeRoot(rootInput);
  const manifestPath = getManifestPath(root, checkpointId);
  if (!existsSync(manifestPath)) {
    throw new Error(`Manifest for ${checkpointId} not found`);
  }

  const manifest = readJsonOrThrow<CheckpointManifest>(manifestPath);
  const storedDir = join(getCheckpointDir(root), checkpointId);
  let valid = 0;
  let invalid = 0;
  let missing = 0;

  for (const file of manifest.files) {
    const storedPath = resolve(storedDir, file.path);
    if (
      !storedPath.startsWith(`${resolve(storedDir)}${process.platform === 'win32' ? '\\' : '/'}`)
    ) {
      invalid += 1;
      continue;
    }
    if (!existsSync(storedPath)) {
      missing += 1;
      continue;
    }
    const hash = computeFileHash(storedPath);
    // eslint-disable-next-line security/detect-possible-timing-attacks -- hash comparison is not attacker-controlled timing
    if (hash === file.sha256) valid += 1;
    else invalid += 1;
  }

  let status: VerificationResult['status'] = 'INTACT';
  if (invalid > 0) status = 'CORRUPTED';
  else if (missing > 0) status = 'PARTIAL';

  return { checkpointId, status, valid, invalid, missing };
}

export function restoreCheckpoint(rootInput: string, checkpointId: string): RestoreResult {
  const started = performance.now();
  const root = normalizeRoot(rootInput);
  const verification = verifyCheckpoint(root, checkpointId);
  if (verification.status !== 'INTACT') {
    throw new Error(`Checkpoint ${checkpointId} is ${verification.status}; restore aborted`);
  }

  const manifest = readJsonOrThrow<CheckpointManifest>(getManifestPath(root, checkpointId));
  const sessionDir = resolve(getSessionRoot(root));
  const storedDir = resolve(getCheckpointDir(root), checkpointId);
  let restored = 0;

  for (const file of manifest.files) {
    const source = resolve(storedDir, file.path);
    const target = resolve(sessionDir, file.path);
    const separator = process.platform === 'win32' ? '\\' : '/';
    if (
      !source.startsWith(`${storedDir}${separator}`) ||
      !target.startsWith(`${sessionDir}${separator}`)
    ) {
      throw new Error(`Unsafe checkpoint path: ${file.path}`);
    }
    ensureDir(dirname(target));
    const temporary = `${target}.${process.pid}.restore.tmp`;
    writeFileSync(temporary, readFileSync(source));
    renameSync(temporary, target);
    restored++;
  }

  return {
    ...verification,
    restored,
    durationMs: Number((performance.now() - started).toFixed(2)),
  };
}

async function main(): Promise<void> {
  const [, , action = 'list'] = process.argv;
  const root = normalizeRoot(process.cwd());
  if (action === 'create') {
    const labelIndex = process.argv.indexOf('--label');
    const manifest = await createCheckpointAsync(root, {
      label: labelIndex >= 0 ? process.argv[labelIndex + 1] : 'cli',
      prune: !process.argv.includes('--no-prune'),
      progress: (message) => console.error(message),
    });
    console.log(JSON.stringify(manifest));
  } else if (action === 'list') {
    console.log(JSON.stringify(listCheckpoints(root)));
  } else if (action === 'verify') {
    // Usage: checkpoint-manager.ts verify <checkpointId>
    // The shared destructuring previously consumed argv[3] as rootArg,
    // which misaligned verify's checkpointId lookup. Root always defaults
    // to cwd — the checkpoint store lives under <root>/.session.
    const checkpointId = process.argv[3] ?? '';
    console.log(JSON.stringify(verifyCheckpoint(root, checkpointId)));
  } else if (action === 'restore') {
    const checkpointId = process.argv[3] ?? '';
    console.log(JSON.stringify(restoreCheckpoint(root, checkpointId)));
  } else if (action === 'prune') {
    const keepCount = parseInt(process.argv[3] ?? '3', 10);
    console.log(JSON.stringify(pruneCheckpoints(root, keepCount)));
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error('[CHECKPOINT] Command failed:', error);
    process.exitCode = 1;
  });
}
