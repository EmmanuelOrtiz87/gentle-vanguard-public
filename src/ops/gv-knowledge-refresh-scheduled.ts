/**
 * Ejecuta el refresh online de GV Knowledge Ops desde la tarea programada diaria.
 * Solo agrega evidencia/propuestas; no aplica cambios de contenido.
 * Ademas: dedup recurrente de Engram (conflicts scan --apply, paginas de 100;
 * el store acumula miles de observaciones, el scan avanza incremental).
 */

import { appendFileSync, mkdirSync } from 'fs';
import { dirname, join, resolve } from 'path';
import { fileURLToPath } from 'url';
import { runSync } from '../core/run-command.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const APP = join(ROOT, 'apps', 'gv-knowledge-ops');
const LOG = join(APP, '.runtime', 'refresh-scheduled.log');
const OFFLINE = process.argv.includes('--offline') || process.env.GV_KNOWLEDGE_REFRESH_OFFLINE === '1';

function log(message: string): void {
  const line = `[${new Date().toISOString()}] ${message}\n`;
  try {
    mkdirSync(join(APP, '.runtime'), { recursive: true });
    appendFileSync(LOG, line);
  } catch {
    // Logging is best-effort; scheduled maintenance must remain fail-safe.
  }
}

try {
  const args = [join(APP, 'scripts', 'refresh.mjs'), ...(OFFLINE ? ['--offline'] : [])];
  const result = runSync(process.execPath, args, {
    cwd: APP,
    windowsHide: true,
  });
  if (result.status === 0) log(`refresh: OK (${OFFLINE ? 'offline review/proposals' : 'sources, review, proposals'})`);
  else log(`refresh: FAIL (exit ${result.status}) ${String(result.stderr).slice(-500)}`);
} catch (error) {
  log(`refresh: FATAL ${error instanceof Error ? error.message : String(error)}`);
}

// Backup diario de la biblioteca (rotacion 14): antes corria solo a mano y el
// ultimo respaldo real era de 2026-10-15 (auditoria 2026-11-29).
try {
  const backup = runSync(process.execPath, [join(APP, 'scripts', 'backup.mjs')], {
    cwd: APP,
    windowsHide: true,
  });
  const lastLine = String(backup.stdout || '').trim().split('\n').filter(Boolean).pop() || '';
  if (backup.status === 0) log(`backup: OK ${lastLine}`);
  else log(`backup: FAIL (exit ${backup.status}) ${String(backup.stderr).slice(-300)}`);
} catch (error) {
  log(`backup: FATAL ${error instanceof Error ? error.message : String(error)}`);
}

// Dedup recurrente de memoria: vincula relaciones de conflicto/duplicado.
// Fail-safe: nunca rompe la tarea diaria; el proximo dia continua la pagina.
try {
  const engram = process.env.ENGRAM_BIN || 'engram';
  const dedup = runSync(engram, [
    'conflicts', 'scan', '--project', 'gentle-vanguard', '--apply', '--yes',
    '--limit', '500', '--concurrency', '4',
  ], { cwd: ROOT, windowsHide: true, timeout: 300000 });
  const out = String(dedup.stdout || '').trim().split('\n').slice(-4).join(' | ');
  if (dedup.status === 0) log('engram-dedup: OK ' + out);
  else log('engram-dedup: FAIL (exit ' + dedup.status + ') ' + out);
} catch (error) {
  log('engram-dedup: FATAL ' + (error instanceof Error ? error.message : String(error)));
}

process.exit(0);
