#!/usr/bin/env node
/**
 * nexus-backup-scheduled.ts — Wrapper silencioso para la tarea programada
 * diaria de Windows (Gentle-Vanguard-Nexus-Backup).
 *
 * Corre `db-backup.ts backup --rehearse` y solo tras el ensayo poda a 14 copias con
 * `prune --keep 14`. Errors are logged and returned as a non-zero exit code so
 * Task Scheduler can report failures without opening a console window.
 *
 * Run (manual): npx tsx src/ops/nexus-backup-scheduled.ts
 * Run (tarea):  node.exe --import tsx src/ops/nexus-backup-scheduled.ts
 */

import { appendFileSync } from 'fs';
import { join, resolve } from 'path';
import { pathToFileURL } from 'url';
import { runSync } from '../core/run-command.js';
import { nexusBackupId } from '../database/nexus/historical-backup.js';

const ROOT = resolve(process.cwd());
const LOG = join(ROOT, '.runtime', 'nexus-backup-scheduled.log');

function log(msg: string): void {
  const line = `[${new Date().toISOString()}] ${msg}\n`;
  try {
    appendFileSync(LOG, line);
  } catch {
    /* best-effort */
  }
  console.log(msg);
}

export function runScheduledBackup(
  root = ROOT,
  runner: typeof runSync = runSync,
  writeLog: (message: string) => void = log,
): number {
  const script = join(root, 'scripts', 'database', 'db-backup.ts');
  const runStep = (name: string, args: string[], successMessage: string): string | null => {
    try {
      const result = runner(process.execPath, args, { cwd: root });
      if (result.status === 0) {
        writeLog(successMessage);
        return result.stdout;
      }
      writeLog(
        `${name}: FAIL (exit ${result.status ?? 'unknown'}) ${String(result.stderr || result.stdout).slice(-300)}`,
      );
    } catch (error) {
      writeLog(`${name}: FAIL ${error instanceof Error ? error.message : String(error)}`);
    }
    return null;
  };

  const output = runStep(
    'backup',
    ['--import', 'tsx', script, 'backup', '--rehearse'],
    'backup: OK',
  );
  let receipt;
  try {
    receipt = JSON.parse(output?.trim().split(/\r?\n/).at(-1) ?? '');
    if (
      typeof receipt?.rehearsed !== 'string' ||
      !nexusBackupId.test(receipt.rehearsed) ||
      typeof receipt.sha256 !== 'string' ||
      !/^[0-9a-f]{64}$/.test(receipt.sha256)
    )
      throw Error('Invalid receipt');
  } catch {
    writeLog('prune: SKIP (backup or rehearsal not verified)');
    return 1;
  }
  writeLog('rehearsal: OK ' + receipt.rehearsed);
  const retention = ['--keep', '14'];
  const prune = runStep(
    'prune',
    [
      '--import',
      'tsx',
      script,
      'prune',
      ...retention,
      '--rehearsed',
      receipt.rehearsed,
      receipt.sha256,
    ],
    'prune: OK (keep 14)',
  );
  return prune === null ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = runScheduledBackup();
}
