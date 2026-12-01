#!/usr/bin/env node
/**
 * visual-sweep — barrido visual de las apps registradas (evidencia, no gate).
 *
 * Para cada app del registro canónico (config/apps.registry.json) captura
 * desktop (1440×1000) + mobile (390×844) con chromium headless (librería
 * playwright — sin CLI, sin ventanas), mide overflow horizontal y deja
 * capturas + summary.json en .runtime/visual-sweep/.
 *
 * Division de trabajo (no se duplica):
 *   - `npm run shell:verify`  → GATE: contrato de identidad GV en vivo (exit 1 si falla).
 *   - `npm run visual:sweep`  → EVIDENCIA: capturas + overflow por app (informe).
 *   - `npm run qa:web -- --url` → PROFUNDIDAD: axe a11y + vitals + wiring de UNA app.
 *
 * Uso:
 *   npm run visual:sweep                          # scope native (apps del stack)
 *   npm run visual:sweep -- --scope all           # nativas + cliente
 *   npm run visual:sweep -- --apps cms,academy    # subset por id de registro
 *   npm run visual:sweep -- --strict              # exit 1 si hay overflow > 2px
 *   npm run visual:sweep -- --json                # solo summary JSON en stdout
 *
 * Exit 0 = barrido completado (sin --strict) · exit 1 = apps inalcanzables o
 * overflow (--strict) · registro inconsistente.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser } from 'playwright';

export interface RegistryApp {
  id: string;
  name: string;
  url: string;
  ports: number[];
  scope: string;
}

export interface SweepTarget {
  id: string;
  url: string;
}

export interface SweepRow {
  app: string;
  viewport: string;
  url: string;
  ok: boolean;
  title?: string;
  overflowPx?: number;
  error?: string;
}

/** Resuelve los targets del barrido desde el registro + apéndices fijos. */
export function loadSweepTargets(
  registry: { apps: RegistryApp[] },
  scope: 'native' | 'all',
  subset?: string[],
): SweepTarget[] {
  const filtered = registry.apps.filter((a) => (scope === 'all' ? true : a.scope === 'native'));
  const targets: SweepTarget[] = filtered.map((a) => ({ id: a.id, url: a.url }));
  // command-center no está en el registro (es el centro mismo): mismo contrato de
  // puerto que apps/command-center/start.ts — runtime ports con fallback 8090.
  targets.push({ id: 'command-center', url: commandCenterUrl() });
  if (!subset) return targets;
  const wanted = new Set(subset);
  const picked = targets.filter((t) => wanted.has(t.id));
  const missing = [...wanted].filter((w) => !picked.some((p) => p.id === w));
  if (missing.length) throw new Error(`ids sin target en el barrido: ${missing.join(', ')}`);
  return picked;
}

function commandCenterUrl(): string {
  try {
    const ports = JSON.parse(
      readFileSync(
        resolve(import.meta.dirname, '../../.runtime/command-center-ports.json'),
        'utf8',
      ),
    ) as { ccPort?: number };
    if (ports.ccPort) return `http://127.0.0.1:${ports.ccPort}`;
  } catch {
    // sin runtime ports → default canónico
  }
  return 'http://127.0.0.1:8090';
}

/** Overflow horizontal visible en px (0 = sin overflow). */
export function overflowPx(scrollWidth: number, viewportWidth: number): number {
  return Math.max(0, scrollWidth - viewportWidth);
}

const VIEWPORTS = [
  { name: 'desktop', width: 1440, height: 1000 },
  { name: 'mobile', width: 390, height: 844 },
] as const;

async function gotoSettled(page: import('playwright').Page, url: string): Promise<void> {
  try {
    await page.goto(url, { waitUntil: 'networkidle', timeout: 20_000 });
  } catch {
    // apps con polling en vivo: load + settle (mismo fallback que qa:web)
    await page.goto(url, { waitUntil: 'load', timeout: 20_000 });
  }
  await page.waitForTimeout(1_200);
}

async function sweepApp(
  browser: Browser,
  target: SweepTarget,
  outDir: string,
): Promise<SweepRow[]> {
  const rows: SweepRow[] = [];
  for (const vp of VIEWPORTS) {
    const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height } });
    const page = await ctx.newPage();
    const row: SweepRow = { app: target.id, viewport: vp.name, url: target.url, ok: false };
    try {
      await gotoSettled(page, target.url);
      row.title = await page.title();
      row.overflowPx = overflowPx(
        await page.evaluate(() => document.documentElement.scrollWidth),
        vp.width,
      );
      await page.screenshot({ path: resolve(outDir, `${target.id}-${vp.name}.png`) });
      row.ok = true;
    } catch (e) {
      row.error = String(e).slice(0, 160);
    }
    rows.push(row);
    await ctx.close();
  }
  return rows;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const option = (name: string, fallback: string) =>
    args.includes(name) ? args[args.indexOf(name) + 1] : fallback;
  const scope = args.includes('--scope') && option('--scope', '') === 'all' ? 'all' : 'native';
  const subset = args.includes('--apps')
    ? option('--apps', '').split(',').filter(Boolean)
    : undefined;
  const jsonOnly = args.includes('--json');
  const strict = args.includes('--strict');
  const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '').replace('-', '');
  const outDir = resolve(option('--out', `.runtime/visual-sweep/${stamp}`));

  const registry = JSON.parse(
    readFileSync(resolve(import.meta.dirname, '../../config/apps.registry.json'), 'utf8'),
  ) as { apps: RegistryApp[] };
  const targets = loadSweepTargets(registry, scope, subset);
  mkdirSync(outDir, { recursive: true });

  const browser = await chromium.launch({ headless: true });
  const rows: SweepRow[] = [];
  try {
    // batches de 3: ~15+ spawns concurrentes saturan Windows (medición 2026-11-06)
    for (let i = 0; i < targets.length; i += 3) {
      const batch = await Promise.all(
        targets.slice(i, i + 3).map(async (t) => sweepApp(browser, t, outDir)),
      );
      rows.push(...batch.flat());
    }
  } finally {
    await browser.close().catch(() => {});
  }

  const summaryPath = resolve(outDir, 'summary.json');
  writeFileSync(summaryPath, JSON.stringify(rows, null, 2));
  const failed = rows.filter((r) => !r.ok);
  const overflows = rows.filter((r) => r.ok && (r.overflowPx ?? 0) > 2);

  if (jsonOnly) {
    console.log(JSON.stringify({ outDir, summaryPath, rows }, null, 2));
  } else {
    console.log(`═══ visual-sweep — ${targets.length} apps × ${VIEWPORTS.length} viewports ═══\n`);
    for (const t of targets) {
      const pair = rows.filter((r) => r.app === t.id);
      const flags = pair
        .map((r) =>
          !r.ok
            ? `${r.viewport}: ERROR ${r.error?.slice(0, 50)}`
            : (r.overflowPx ?? 0) > 2
              ? `${r.viewport}: OVERFLOW ${r.overflowPx}px`
              : `${r.viewport}: ok`,
        )
        .join(' · ');
      console.log(`${pair.every((r) => r.ok) ? '✅' : '❌'} ${t.id.padEnd(22)} ${flags}`);
    }
    console.log(
      `\ncapturas: ${rows.length - failed.length}/${rows.length} OK · ` +
        `overflow: ${overflows.length} · salida: ${summaryPath}`,
    );
  }
  if (failed.length && !overflows.length && !strict) process.exitCode = 0; // evidencia igual útil
  if (strict && (failed.length || overflows.length)) process.exitCode = 1;
}

// Solo corre main cuando es el proceso principal (los tests importan las funciones puras).
if (
  import.meta.url === `file://${process.argv[1]?.replace(/\\/g, '/')}` ||
  process.argv[1]?.endsWith('visual-sweep.ts')
) {
  main().catch((e) => {
    console.error('visual-sweep error:', e);
    process.exit(1);
  });
}
