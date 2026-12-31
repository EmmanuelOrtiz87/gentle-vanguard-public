#!/usr/bin/env node
/**
 * run-command.ts — Centralized command execution wrapper.
 *
 * Ensures ALL child processes in the stack:
 * 1. Use `windowsHide: true` (no flashing cmd windows on Windows)
 * 2. Use direct argv arrays instead of shell strings (no cmd.exe wrapping)
 * 3. Have consistent timeout handling
 * 4. Have consistent stdio configuration
 *
 * Usage:
 *   import { run, runSync } from './core/run-command.js';
 *
 *   // Async spawn (non-blocking)
 *   const child = run('npx', ['tsx', 'script.ts', '--arg'], { cwd: '/path' });
 *
 *   // Sync spawn (blocking)
 *   const result = runSync('npx', ['tsx', 'script.ts', '--arg']);
 *   console.log(result.stdout, result.stderr, result.status);
 *
 *   // Shell fallback (when you MUST use shell)
 *   const result = runSyncShell('npx tsx script.ts --arg');
 */

import {
  spawn,
  spawnSync,
  type SpawnOptions,
  type SpawnSyncOptions,
  type ChildProcess,
} from 'child_process';
import { planCommand } from './windows-command.js';
import { createRequire } from 'module';
import { pathToFileURL } from 'url';
import { modelSessionScope } from '../ml/model-session-state.js';

const TSX_LOADER = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href;

// ─── Types ────────────────────────────────────────────────────────────

export interface RunSyncResult {
  stdout: string;
  stderr: string;
  status: number | null;
  error: Error | null;
  signal: string | null;
}

export type RunOptions = Partial<SpawnOptions> &
  Partial<SpawnSyncOptions> & {
    cwd?: string;
    timeout?: number;
    env?: Record<string, string | undefined>;
    maxBuffer?: number;
    encoding?: BufferEncoding | 'utf-8';
  };

// ─── Defaults ─────────────────────────────────────────────────────────

const DEFAULT_OPTIONS: SpawnOptions = {
  windowsHide: true, // CRITICAL: no flashing cmd windows on Windows
  stdio: 'pipe', // capture output by default
};

const DEFAULT_SYNC_OPTIONS: SpawnSyncOptions = {
  windowsHide: true, // CRITICAL: no flashing cmd windows on Windows
  stdio: 'pipe', // capture output by default
  encoding: 'utf-8' as const,
  maxBuffer: 1024 * 1024, // 1MB default
};

// ─── Async spawn ──────────────────────────────────────────────────────

/**
 * Spawn a child process with windowsHide:true enforced.
 * Use direct argv array — no shell wrapping.
 *
 * @param command - The command to run (e.g. 'npx', 'node', 'git')
 * @param args - Array of arguments (e.g. ['tsx', 'script.ts'])
 * @param options - Optional spawn options
 * @returns ChildProcess instance
 */
export function run(command: string, args: string[] = [], options: RunOptions = {}): ChildProcess {
  const spawnOpts: SpawnOptions = {
    ...(DEFAULT_OPTIONS as SpawnOptions),
    ...(options as SpawnOptions),
    cwd: options.cwd ?? process.cwd(),
    env: options.env ? { ...process.env, ...options.env } : process.env,
    stdio: options.stdio ?? 'pipe',
  };

  const {
    command: exe,
    args: argv,
    ...flags
  } = planCommand(command, args, options.cwd, options.env);
  return spawn(exe, argv, { ...spawnOpts, ...flags });
}

// ─── Sync spawn ───────────────────────────────────────────────────────

/**
 * Spawn a child process synchronously with windowsHide:true enforced.
 * Use direct argv array — no shell wrapping.
 *
 * @param command - The command to run (e.g. 'npx', 'node', 'git')
 * @param args - Array of arguments (e.g. ['tsx', 'script.ts'])
 * @param options - Optional spawn options
 * @returns RunSyncResult with stdout, stderr, status, error
 */
/**
 * rtk semi-automático (2026-10-31): comandos de solo lectura de alta salida se
 * enrutan por rtk (Apache-2.0) para comprimir lo que entra al contexto. Sin hook
 * global (norma procesos-ocultos): solo captura síncrona, con fallback completo
 * al comando original si rtk no está disponible o falla. GV_RTK=0 lo apaga.
 */
const RTK_READ_ONLY = new Set(['ls', 'dir']);
const RTK_GIT_SUBCOMMANDS = new Set(['status', 'log', 'branch', 'diff']);
let rtkAvailable: boolean | null = null;

function shouldRouteRtk(command: string, args: string[], options: RunOptions): boolean {
  if (process.env.GV_RTK === '0') return false;
  if (process.env.VITEST || process.env.NODE_ENV === 'test') return false;
  // Solo captura síncrona (stdio pipe): si el caller quiere ver el output, no se toca.
  if (options.stdio && options.stdio !== 'pipe') return false;
  const first = (args[0] ?? '').toLowerCase();
  const readOnly = command === 'git' ? RTK_GIT_SUBCOMMANDS.has(first) : RTK_READ_ONLY.has(command);
  if (!readOnly) return false;
  if (rtkAvailable === null) {
    rtkAvailable =
      spawnSync('rtk', ['--version'], { windowsHide: true, timeout: 5_000 }).status === 0;
  }
  return rtkAvailable;
}

export function runSync(
  command: string,
  args: string[] = [],
  options: RunOptions = {},
): RunSyncResult {
  if (shouldRouteRtk(command, args, options)) {
    const routed = runSyncDirect('rtk', [command, ...args], options);
    if (routed.status === 0 && routed.stdout.trim()) return routed;
    // rtk falló o devolvió vacío: fallback silencioso al comando original
  }
  return runSyncDirect(command, args, options);
}

function runSyncDirect(
  command: string,
  args: string[] = [],
  options: RunOptions = {},
): RunSyncResult {
  const spawnOpts: SpawnSyncOptions = {
    ...(DEFAULT_SYNC_OPTIONS as SpawnSyncOptions),
    ...(options as SpawnSyncOptions),
    cwd: options.cwd ?? process.cwd(),
    timeout: options.timeout,
    env: options.env ? { ...process.env, ...options.env } : process.env,
    stdio: options.stdio ?? 'pipe',
    maxBuffer: options.maxBuffer ?? 1024 * 1024,
  };

  try {
    const {
      command: exe,
      args: argv,
      ...flags
    } = planCommand(command, args, options.cwd, options.env);
    const result = spawnSync(exe, argv, { ...spawnOpts, ...flags });
    return {
      stdout: (result.stdout ?? '') as string,
      stderr: (result.stderr ?? '') as string,
      status: result.status,
      error: result.error ?? null,
      signal: result.signal,
    };
  } catch (err) {
    return {
      stdout: '',
      stderr: '',
      status: null,
      error: err instanceof Error ? err : new Error(String(err)),
      signal: null,
    };
  }
}

// ─── Shell fallback (only when necessary) ─────────────────────────────

/**
 * Run a command via shell with windowsHide:true.
 * USE ONLY when you need shell features (pipes, globs, redirects).
 * Prefer run()/runSync() with direct argv arrays.
 */
export function runSyncShell(command: string, options: RunOptions = {}): RunSyncResult {
  const isWindows = process.platform === 'win32';
  const shellCmd = isWindows ? process.env.ComSpec || 'cmd.exe' : '/bin/sh';
  const shellArgs = isWindows ? ['/d', '/s', '/c', command] : ['-c', command];

  const spawnOpts: SpawnSyncOptions = {
    ...DEFAULT_SYNC_OPTIONS,
    cwd: options.cwd ?? process.cwd(),
    timeout: options.timeout,
    env: options.env ? { ...process.env, ...options.env } : undefined,
    stdio: options.stdio ?? 'pipe',
    maxBuffer: options.maxBuffer ?? 1024 * 1024,
    windowsHide: true,
  };

  try {
    const result = spawnSync(shellCmd, shellArgs, spawnOpts);
    return {
      stdout: (result.stdout ?? '') as string,
      stderr: (result.stderr ?? '') as string,
      status: result.status,
      error: result.error ?? null,
      signal: result.signal,
    };
  } catch (err) {
    return {
      stdout: '',
      stderr: '',
      status: null,
      error: err instanceof Error ? err : new Error(String(err)),
      signal: null,
    };
  }
}

// ─── Windows-specific: npx wrapper ────────────────────────────────────

/**
 * Run a script with tsx (the most common pattern in the stack).
 *
 * Uses Node's in-process loader: `node --import tsx <script>`. The script runs
 * in the spawned node process itself — no shell, no `.cmd` shim, and critically
 * NO grandchild process. The previous form (delegating to the tsx CLI wrapper)
 * made it re-spawn the script as a grandchild WITHOUT `windowsHide`, so on
 * Windows every hidden/detached launcher leaked a visible console window
 * (flashing one-shots, lingering daemons). With `--import tsx` the child PID is
 * the real script process and inherits CREATE_NO_WINDOW.
 *
 * `tsx` must be resolvable from `options.cwd` (repo root and
 * apps/web-dashboard both install it locally).
 */
export function runNpxTsx(
  script: string,
  scriptArgs: string[] = [],
  options: RunOptions = {},
): ChildProcess {
  // Un puente stdio sin identidad debe vincularse antes de crear al primer
  // hijo. Si lo hace el hijo, el siguiente comando recibe otra selección.
  modelSessionScope();
  return run(process.execPath, ['--import', TSX_LOADER, script, ...scriptArgs], options);
}

/**
 * Run a script with tsx synchronously (same in-process loader form as runNpxTsx).
 */
export function runNpxTsxSync(
  script: string,
  scriptArgs: string[] = [],
  options: RunOptions = {},
): RunSyncResult {
  modelSessionScope();
  return runSync(process.execPath, ['--import', TSX_LOADER, script, ...scriptArgs], options);
}
