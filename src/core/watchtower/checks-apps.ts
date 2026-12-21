// Command Center apps registry check (apps-registry component).
// Vigila las apps NATIVAS del stack a través de CC: presencia en el registro,
// contratos de ciclo de vida (start.sh/stop.sh) y coherencia de estado
// (proceso vivo sin pid = proceso adoptado/zombie).
//
// 2026-11-11: la lista de apps sale del registro UNICO
// (config/apps.registry.json, scope `native`). Las apps de cliente
// (scope `client`) las vigila el Sandbox, no este check.

import { existsSync } from 'fs';
import { join } from 'path';
import { runNpxTsxSync } from '../run-command.js';
import { isOnDemand } from '../app-keepalive-policy.js';
import { RUNTIME_DIR, ROOT, addResult, quiet } from './context.js';
import { fileExists, readJson } from './helpers.js';
import { log } from '../../utils/logger.js';
import { nativeApps, type AppRegistryEntry } from '../../ops/app-registry.js';

const logger = log('CORE-WATCHTOWER-CHECKS-APPS');

/**
 * Apps que el Command Center debe exponer: las NATIVAS del stack.
 *
 * 2026-11-11: la lista sale del registro UNICO (config/apps.registry.json)
 * en vez de una copia a mano. Las apps de cliente (scope `client`) las
 * vigila el Sandbox: este check ya no las mira.
 */
export interface ExpectedApp {
  id: string;
  /** Carpeta de la app, relativa a la raiz del repo. */
  dir: string;
  /** Puerto de UI (del `url` del registro; fallback `ports[0]`). */
  uiPort: number | null;
}

/**
 * Puerto de UI de una app: el del `url` del registro (la UI es lo que el
 * operador abre) y, si no hay url, el primer puerto declarado.
 *
 * OJO (dashboard): su puerto de websocket es DINAMICO (8080 por defecto,
 * .runtime/dashboard-ports.json). Por eso el puerto de UI sale del `url` y
 * nunca de una lista de puertos fija.
 */
export function uiPortOf(entry: AppRegistryEntry): number | null {
  const fromUrl = entry.url?.match(/:(\d{2,5})(?:[/]|$)/);
  if (fromUrl) return Number(fromUrl[1]);
  return entry.ports?.[0] ?? null;
}

/**
 * Lista de apps esperada, DERIVADA del registro unico (no copiada a mano).
 * `root` es la raiz del stack: la que contiene `config/apps.registry.json`.
 */
export function deriveExpectedApps(root: string): ExpectedApp[] {
  return nativeApps(root).map((entry) => ({
    id: entry.id,
    dir: entry.dir,
    uiPort: uiPortOf(entry),
  }));
}

/** Directorio de la app (del registro: ids y carpetas ya no se duplican). */
function appDir(dir: string): string {
  return join(ROOT, dir);
}

interface CcApp {
  id: string;
  status: string;
  processes: Array<{ name: string; pid: number | null; port: number; alive: boolean }>;
}

/**
 * Puertos donde puede estar el Command Center, en orden de preferencia.
 *
 * `command-center-ports.json` registra el puerto donde CAYO el servidor si el
 * preferido estaba ocupado, pero el archivo puede quedar VIEJO (medido
 * 2026-11-06: `ccPort: 8099` de un dia antes mientras el CC escuchaba en
 * 8090). Sondear solo ese puerto convertia un CC SANO en un FAIL permanente
 * del gate `apps-registry`. Por eso se sondean los candidatos y gana el que
 * RESPONDA.
 */
const CC_PREFERRED_PORT = 8090;

async function ccPorts(): Promise<number[]> {
  const portsFile = join(RUNTIME_DIR, 'command-center-ports.json');
  const candidates: number[] = [];
  if (fileExists(portsFile)) {
    try {
      const data = readJson(portsFile);
      if (typeof data.ccPort === 'number') candidates.push(data.ccPort);
    } catch {
      /* fallback abajo */
    }
  }
  candidates.push(CC_PREFERRED_PORT);
  return [...new Set(candidates)];
}

async function fetchCcApps(port: number): Promise<CcApp[] | null> {
  // Retry idempotente (patrón upstream gentle-ai): dentro del run largo el
  // fetch a CC puede colgar (pool de undici + event loop bloqueado por checks
  // sync previos) o fallar instantáneo — 3 intentos cortos lo absorben.
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/apps`, {
        signal: AbortSignal.timeout(10000),
      });
      if (res.ok) return (await res.json()) as CcApp[];
    } catch {
      /* siguiente intento */
    }
    if (attempt < 3) {
      await new Promise((r) => setTimeout(r, 1500 * attempt));
    }
  }
  return null;
}

export async function checkAppsRegistry() {
  if (!quiet) logger.info('  [Apps Registry] Checking via Command Center...');

  const ports = await ccPorts();
  let apps: CcApp[] | null = null;
  let livePort = 0;
  for (const port of ports) {
    const found = await fetchCcApps(port);
    if (found) {
      apps = found;
      livePort = port;
      break;
    }
  }

  if (!apps) {
    if (isOnDemand('command-center', ROOT)) {
      const live = await Promise.all(
        ports.map((port) =>
          fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(2000) })
            .then(() => true)
            .catch(() => false),
        ),
      );
      if (live.some(Boolean)) {
        addResult(
          'apps-registry',
          'command-center API',
          'FAIL',
          'El panel responde pero no se pudo leer el catálogo.',
          'inspect',
        );
        return;
      }
      addResult(
        'apps-registry',
        'command-center API',
        'SKIP',
        'Panel sin respuesta. Inicio manual con npm run cc:start.',
        'ok',
      );
      return;
    }
    addResult(
      'apps-registry',
      `command-center API (:${ports.join(', :')})`,
      'FAIL',
      'No responde. Revisá Command Center con npm run cc:start.',
      'restart',
    );
    return;
  }
  addResult(
    'apps-registry',
    `command-center API (:${livePort})`,
    'PASS',
    `${apps.length} apps registradas`,
    'ok',
  );

  const byId = new Map(apps.map((a) => [a.id, a]));

  // La lista esperada sale del registro unico (scope native). Si el registro
  // no se puede leer, el check no puede afirmar nada: se reporta el defecto.
  let expectedApps: ExpectedApp[];
  try {
    expectedApps = deriveExpectedApps(ROOT);
  } catch (err) {
    addResult(
      'apps-registry',
      'registro de apps',
      'FAIL',
      `no se pudo leer config/apps.registry.json: ${(err as Error).message}`,
      'verify',
    );
    return;
  }

  for (const expected of expectedApps) {
    const app = byId.get(expected.id);
    if (!app) {
      addResult(
        'apps-registry',
        `registro: ${expected.id}`,
        'FAIL',
        'Falta en APPS_REGISTRY de CC',
        'verify',
      );
      continue;
    }
    addResult('apps-registry', `registro: ${expected.id}`, 'PASS', `status=${app.status}`, 'ok');

    // Contrato de ciclo de vida: start.sh + stop.sh en el directorio de la app.
    const dir = appDir(expected.dir);
    for (const script of ['start.sh', 'stop.sh']) {
      if (existsSync(join(dir, script))) {
        addResult('apps-registry', `${expected.id}:${script}`, 'PASS', 'presente', 'ok');
      } else {
        addResult(
          'apps-registry',
          `${expected.id}:${script}`,
          'FAIL',
          'falta el script nativo',
          'verify',
        );
      }
    }

    // Coherencia: proceso con puerto vivo pero pid desconocido = adoptado/zombie.
    for (const proc of app.processes ?? []) {
      if (proc.alive && proc.pid === null) {
        addResult(
          'apps-registry',
          `${expected.id}:${proc.name} (:${proc.port})`,
          'WARN',
          'puerto vivo sin pid conocido — proceso adoptado o pidfile stale; verificar dueño real del puerto',
          'verify',
        );
      }
    }
  }
}

/**
 * Vigila la salud de las 14 apps via el per-app audit (Layer 5 stack-verify).
 *
 * Corre `npx tsx src/ops/stack-audit-apps.ts --json --plan` (NO ejecuta npm run
 * typecheck/test — eso dura ~3min y el watchtower ya tiene un check 'typecheck'
 * global). El audit en modo plan reporta que apps existen + que scripts
 * tienen, suficiente para detectar:
 *  - app removida o renombrada (desaparecio del discoverApps)
 *  - app nueva sin scripts typecheck/test (deberia ser PASS con scripts)
 *  - app existente que perdio sus scripts (regresion)
 *
 * Si el audit falla o retorna apps sin scripts (WARN), lo refleja en el
 * resultado del watchtower para que el operador lo vea en `npm run
 * watchtower:health`.
 *
 * Timeout 30s (solo discovery + lectura de package.json, no npm run).
 */
export async function checkAppsAudit() {
  if (!quiet) logger.info('  [Apps Audit] Layer 5 (plan mode)...');

  let stdout = '';
  try {
    const r = runNpxTsxSync('src/ops/stack-audit-apps.ts', ['--json', '--plan'], {
      cwd: ROOT,
      timeout: 30_000,
    });
    if (r.status !== 0) {
      addResult(
        'apps-audit',
        'stack-audit-apps --json --plan',
        'FAIL',
        `exit=${r.status}: ${(r.stderr || r.stdout || '').slice(0, 200)}`,
        'verify',
      );
      return;
    }
    stdout = r.stdout || '';
  } catch (err) {
    addResult(
      'apps-audit',
      'stack-audit-apps --json --plan',
      'FAIL',
      `excepcion: ${(err as Error).message.slice(0, 200)}`,
      'verify',
    );
    return;
  }

  let parsed: {
    audits: Array<{ app: string; status: string; checks: Array<{ kind: string; status: string }> }>;
  };
  try {
    parsed = JSON.parse(stdout);
  } catch {
    addResult(
      'apps-audit',
      'JSON parse',
      'FAIL',
      `stdout no es JSON: ${stdout.slice(0, 200)}`,
      'verify',
    );
    return;
  }

  const apps = parsed.audits || [];
  const pass = apps.filter((a) => a.status === 'PASS').length;
  const warn = apps.filter((a) => a.status === 'WARN').length;
  const fail = apps.filter((a) => a.status === 'FAIL').length;

  // En plan mode (--plan) el audit NO ejecuta npm run, todos los checks son
  // SKIP. Solo emitimos el resumen (cantidad de apps descubiertas). Las
  // advertencias de 'apps sin scripts' solo se emiten cuando el audit REAL
  // ejecuto y detecto que la app no tiene scripts definidos.
  const executed = apps.some((a) => a.checks.some((c) => c.status !== 'SKIP'));

  if (executed) {
    const orphans = apps.filter(
      (a) => a.checks.length === 0 || a.checks.every((c) => c.status === 'SKIP'),
    );
    for (const a of orphans) {
      addResult(
        'apps-audit',
        `audit:${a.app}`,
        'WARN',
        'app sin scripts typecheck/test/lint — no auditable; agregar scripts o documentar exclusion',
        'verify',
      );
    }
  }

  // Resumen agregado.
  if (fail > 0) {
    addResult(
      'apps-audit',
      'resumen',
      'FAIL',
      `${apps.length} apps: ${pass} PASS / ${warn} WARN / ${fail} FAIL`,
      'rebuild',
    );
  } else if (!executed) {
    // Plan mode only discovers apps and scripts; it intentionally does not
    // execute checks. SKIP here is an informational state, not a defect.
    addResult(
      'apps-audit',
      'resumen',
      'PASS',
      `${apps.length} apps descubiertas; ejecución de checks diferida (plan mode)`,
      'ok',
    );
  } else if (warn > 0) {
    addResult(
      'apps-audit',
      'resumen',
      'WARN',
      `${apps.length} apps: ${pass} PASS / ${warn} WARN${executed ? ' (apps sin scripts auditables)' : ' (plan mode)'}`,
      'ok',
    );
  } else {
    addResult('apps-audit', 'resumen', 'PASS', `${apps.length} apps con scripts auditables`, 'ok');
  }
}
