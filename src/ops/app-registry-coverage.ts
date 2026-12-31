#!/usr/bin/env node
/**
 * apps-registry-coverage — toda carpeta de `apps/` está registrada o excluida
 * con motivo. Cierra el drift "31 directorios vs 28 registrados": antes una
 * app nueva se agregaba al repo y nadie se enteraba de que faltaba en el
 * registro único (`config/apps.registry.json`).
 *
 * Uso:
 *   npm run apps:registry:check          # tabla + exit 1 si hay drift
 *   npm run apps:registry:check -- --json
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runSync } from '../core/run-command.js';

import { LOCAL_QUARANTINE, isQuarantinedApp } from '../core/local-quarantine.js';
export { LOCAL_QUARANTINE, isQuarantinedApp };

interface ExclusionsFile {
  excluded?: Array<{ dir: string; kind?: string; reason?: string }>;
}

export interface CoverageReport {
  registered: number;
  excluded: number;
  uncovered: string[];
  missingDirs: string[];
  overlaps: string[];
  staleExclusions: string[];
  quarantined: string[];
  quarantineViolations: string[];
}

const norm = (dir: string): string => dir.replace(/\\/g, '/').replace(/\/+$/, '');

export function checkCoverage(root: string): CoverageReport {
  const registry = JSON.parse(readFileSync(join(root, 'config', 'apps.registry.json'), 'utf8')) as {
    apps?: Array<{ dir?: string }>;
  };
  const exclusionsPath = join(root, 'config', 'apps.registry-exclusions.json');
  const exclusions: ExclusionsFile = existsSync(exclusionsPath)
    ? (JSON.parse(readFileSync(exclusionsPath, 'utf8')) as ExclusionsFile)
    : {};

  const registered = new Set((registry.apps ?? []).map((a) => norm(a.dir ?? '')).filter(Boolean));
  const excluded = new Set((exclusions.excluded ?? []).map((e) => norm(e.dir)).filter(Boolean));
  const dirs = readdirSync(join(root, 'apps'), { withFileTypes: true })
    .filter((e) => e.isDirectory() && !e.name.startsWith('.'))
    .map((e) => `apps/${e.name}`);

  const quarantined = dirs.filter(isQuarantinedApp);
  const uncovered = dirs.filter(
    (d) => !isQuarantinedApp(d) && !registered.has(d) && !excluded.has(d),
  );
  const declared = [...registered, ...excluded].some((d) => {
    const path = resolve(root, d).toLowerCase();
    const target = resolve(root, LOCAL_QUARANTINE).toLowerCase();
    return path === target || path.startsWith(target + sep);
  });
  // Consultar solo el índice, incluso si la ruta ya desapareció del disco.
  let unsafe = declared;
  if (quarantined.length || existsSync(join(root, '.git'))) {
    const index = runSync('git', ['ls-files', '-z', '--', ':(icase,literal)' + LOCAL_QUARANTINE], {
      cwd: root,
      timeout: 10000,
    });
    unsafe ||= index.status !== 0 || Boolean(index.stdout);
  }
  const missingDirs = [...registered, ...excluded].filter((d) => !existsSync(join(root, d)));
  const overlaps = [...registered].filter((d) => excluded.has(d));
  const staleExclusions = [...excluded].filter((d) => registered.has(d));

  return {
    registered: registered.size,
    excluded: excluded.size,
    uncovered,
    missingDirs,
    overlaps,
    staleExclusions,
    quarantined,
    quarantineViolations: unsafe ? [LOCAL_QUARANTINE] : [],
  };
}

function main(): void {
  const root = resolve(process.cwd());
  const report = checkCoverage(root);
  const ok =
    report.uncovered.length === 0 &&
    report.missingDirs.length === 0 &&
    report.overlaps.length === 0 &&
    report.quarantineViolations.length === 0;
  if (process.argv.includes('--json')) {
    console.log(JSON.stringify({ ok, ...report }, null, 2));
  } else {
    console.log(
      `[apps-registry] ${report.registered} registradas · ${report.excluded} excluidas con motivo`,
    );
    for (const dir of report.uncovered)
      console.log(
        `  ERROR: ${dir} no está registrada ni excluida (agregar al registro o a exclusions)`,
      );
    for (const dir of report.missingDirs) console.log(`  ERROR: ${dir} declarada pero no existe`);
    for (const dir of report.overlaps)
      console.log(`  ERROR: ${dir} registrada Y excluida a la vez`);
    for (const dir of report.staleExclusions)
      console.log(`  WARN: ${dir} figura como exclusión obsoleta (ya está registrada)`);
    for (const dir of report.quarantined)
      console.log(`  CUARENTENA: ${dir} no pertenece al inventario de entrega`);
    for (const dir of report.quarantineViolations)
      console.log(`  ERROR: ${dir} declarado, presente en el índice o sin evidencia de Git`);
    if (ok) console.log('  OK: cobertura completa');
  }
  if (!ok) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
