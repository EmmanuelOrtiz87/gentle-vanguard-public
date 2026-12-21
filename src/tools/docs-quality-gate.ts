#!/usr/bin/env node

/**
 * docs-quality-gate.ts — Guardrail estructural y editorial de documentación del stack.
 *
 * Verifica en una sola pasada determinista (sin red ni dependencias externas):
 *   1. Todos los paquetes en `packages/*` tienen `README.md` no vacío.
 *   2. Todas las apps registradas (`config/apps.registry.json`) y excluidas
 *      declaradas (`config/apps.registry-exclusions.json`) tienen `README.md`
 *      y guía de uso (`docs/uso.md` o ruta declarada) no vacíos.
 *   3. Cero bloques de código Markdown sin cerrar en la documentación principal,
 *      paquetes, apps y READMEs standalone.
 *   4. Todas las imágenes locales relativas `![...](ruta)` existen en disco
 *      (con mapa explícito para los remapeos de exportación standalone).
 *   5. Cero fugas internas del stack (`../../rules/`, `cd apps/`, `tests/evidence`,
 *      `apps/vanguard-connect`, etc.) en superficies públicas y standalone.
 *   6. Alineación de versión entre `package.json` y el comando SHA-256 en los
 *      READMEs standalone de instaladores (`gv-music`, `gv-agenda`).
 *
 * Uso:
 *   node --import tsx src/tools/docs-quality-gate.ts
 *   node --import tsx src/tools/docs-quality-gate.ts --json
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { readJsonOrThrow } from '../core/json-io.js';
import { checkVisualFreshness } from './doc-visual-studio.js';

export type DocsQualityCheck =
  | 'package-readme'
  | 'app-readme'
  | 'app-usage-guide'
  | 'unclosed-code-fence'
  | 'broken-image'
  | 'standalone-leak'
  | 'standalone-version'
  | 'visual-freshness';

export interface DocsQualityFinding {
  check: DocsQualityCheck;
  file: string;
  message: string;
}

export interface DocsQualityReport {
  ok: boolean;
  checkedFiles: number;
  checksRun: number;
  findings: DocsQualityFinding[];
}

interface AppsRegistryFile {
  apps: Array<{ id: string; dir: string }>;
}

interface AppsExclusionsFile {
  excluded: Array<{ dir: string }>;
}

interface PackageJsonVersion {
  version?: string;
}

const APP_USAGE_GUIDE_OVERRIDES: Record<string, string> = {
  'apps/gv-deck': 'source/personal/docs/uso.md',
  'apps/vanguard-connect': 'docs/README.md',
};

/**
 * Remapeos de exportación donde el README vive en `standalone/` dentro del
 * monorepo pero el exportador coloca la imagen en otra ruta relativa al repo
 * independiente final. Cada entrada se verifica igualmente contra el archivo
 * real en el monorepo.
 */
const STANDALONE_IMAGE_REMAPS: Record<string, Record<string, string>> = {
  'apps/voice-studio/standalone/README.md': {
    // src/ops/voice-private-map.ts conserva esta ruta desde la raíz de GV-Voice-Studio
    'apps/voice-studio/tests/screenshots/desktop-dark-1440.png':
      'apps/voice-studio/tests/screenshots/desktop-dark-1440.png',
  },
  'apps/vanguard-connect/standalone/README.md': {
    // apps/vanguard-connect/scripts/package-installer.ts copia tests/evidence/* -> docs/screenshots/*
    'docs/screenshots/desktop-inbox.png':
      'apps/vanguard-connect/tests/evidence/vanguard-connect-desktop.png',
    'docs/screenshots/assistant-desktop.png':
      'apps/vanguard-connect/tests/evidence/vanguard-connect-assistant-desktop.png',
  },
};

const COMMON_LEAK_PATTERNS: ReadonlyArray<{ label: string; pattern: RegExp }> = [
  { label: '../../rules/', pattern: /\.\.\/\.\.\/rules\// },
  { label: 'apps/vanguard-connect', pattern: /\bapps\/vanguard-connect\b/ },
  { label: 'tests/evidence', pattern: /\btests\/evidence\b/ },
  { label: 'cd apps/', pattern: /\bcd\s+apps\// },
];

const STANDALONE_ONLY_LEAK_PATTERNS: ReadonlyArray<{ label: string; pattern: RegExp }> = [
  { label: 'workspace GV', pattern: /\bworkspace\s+GV\b/i },
  { label: 'Command Center', pattern: /\bCommand\s+Center\b/ },
];

const STANDALONE_VERSION_CHECKS: ReadonlyArray<{
  readmeRel: string;
  pkgRel: string;
  installerPrefix: string;
}> = [
  {
    readmeRel: 'apps/gv-music/standalone/README.md',
    pkgRel: 'apps/gv-music/package.json',
    installerPrefix: 'GV-Music-',
  },
  {
    readmeRel: 'apps/gv-agenda/standalone/README.md',
    pkgRel: 'apps/gv-agenda/package.json',
    installerPrefix: 'GV-Agenda-',
  },
];

function toPosix(p: string): string {
  return p.replaceAll('\\', '/');
}

function isNonEmptyFile(absPath: string): boolean {
  if (!existsSync(absPath)) return false;
  const st = statSync(absPath);
  if (!st.isFile() || st.size === 0) return false;
  return readFileSync(absPath, 'utf-8').trim().length > 0;
}

function listImmediateMarkdown(dirAbs: string): string[] {
  if (!existsSync(dirAbs)) return [];
  return readdirSync(dirAbs, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.md'))
    .map((entry) => join(dirAbs, entry.name))
    .sort();
}

export function findUnclosedFenceLine(markdown: string): number | null {
  const lines = markdown.split(/\r?\n/);
  let open: { char: '`' | '~'; len: number; line: number } | null = null;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? '';
    const match = /^[ ]{0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (!match) continue;

    const marker = match[1] ?? '';
    const trailing = match[2] ?? '';
    const char = marker[0] as '`' | '~';
    const len = marker.length;

    if (!open) {
      // CommonMark: backtick fence info strings cannot contain backticks
      if (char === '`' && trailing.includes('`')) continue;
      open = { char, len, line: i + 1 };
    } else if (char === open.char && len >= open.len && /^\s*$/.test(trailing)) {
      open = null;
    }
  }

  return open ? open.line : null;
}

export function extractLocalMarkdownImages(
  markdown: string,
): Array<{ line: number; target: string }> {
  const lines = markdown.split(/\r?\n/);
  const results: Array<{ line: number; target: string }> = [];
  let open: { char: '`' | '~'; len: number } | null = null;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? '';
    const fenceMatch = /^[ ]{0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fenceMatch) {
      const marker = fenceMatch[1] ?? '';
      const trailing = fenceMatch[2] ?? '';
      const char = marker[0] as '`' | '~';
      const len = marker.length;
      if (!open) {
        if (!(char === '`' && trailing.includes('`'))) {
          open = { char, len };
        }
      } else if (char === open.char && len >= open.len && /^\s*$/.test(trailing)) {
        open = null;
      }
      continue;
    }
    if (open) continue;

    // Strip inline code spans so literal examples like `![alt](foo.png)` are ignored.
    const withoutInlineCode = line.replace(/`[^`]*`/g, '');
    const imgRe = /!\[[^\]]*\]\(([^)]+)\)/g;
    let m: RegExpExecArray | null;
    while ((m = imgRe.exec(withoutInlineCode)) !== null) {
      const raw = (m[1] ?? '').trim();
      if (!raw) continue;

      let target = raw;
      if (target.startsWith('<')) {
        const end = target.indexOf('>');
        target = end > 1 ? target.slice(1, end).trim() : target.slice(1).trim();
      } else {
        // Drop optional markdown title after whitespace: path "title"
        target = target.split(/\s+/)[0] ?? '';
      }

      if (
        !target ||
        target.startsWith('http://') ||
        target.startsWith('https://') ||
        target.startsWith('data:') ||
        target.startsWith('#')
      ) {
        continue;
      }

      const cleanTarget = target.split(/[?#]/)[0] ?? '';
      if (!cleanTarget) continue;
      results.push({ line: i + 1, target: cleanTarget });
    }
  }

  return results;
}

function collectAppDirectories(root: string): string[] {
  const dirs = new Set<string>();
  const registryPath = join(root, 'config', 'apps.registry.json');
  if (existsSync(registryPath)) {
    const reg = readJsonOrThrow<AppsRegistryFile>(registryPath);
    for (const app of reg.apps) {
      if (app.dir) dirs.add(toPosix(app.dir));
    }
  }

  const exclusionsPath = join(root, 'config', 'apps.registry-exclusions.json');
  if (existsSync(exclusionsPath)) {
    const excl = readJsonOrThrow<AppsExclusionsFile>(exclusionsPath);
    for (const item of excl.excluded) {
      if (item.dir) dirs.add(toPosix(item.dir));
    }
  }

  return [...dirs].sort();
}

export function runDocsQualityGate(root: string = process.cwd()): DocsQualityReport {
  const findings: DocsQualityFinding[] = [];
  const markdownFilesToScan = new Set<string>();
  let checksRun = 0;

  // 1. Every package under packages/* has a non-empty README.md
  const packagesDir = join(root, 'packages');
  if (existsSync(packagesDir)) {
    const pkgDirs = readdirSync(packagesDir, { withFileTypes: true })
      .filter((d) => d.isDirectory() && !d.name.startsWith('.') && d.name !== 'node_modules')
      .map((d) => d.name)
      .sort();

    for (const pkg of pkgDirs) {
      checksRun += 1;
      const readmeAbs = join(packagesDir, pkg, 'README.md');
      if (!isNonEmptyFile(readmeAbs)) {
        findings.push({
          check: 'package-readme',
          file: `packages/${pkg}/README.md`,
          message: `El paquete packages/${pkg} no tiene README.md no vacío.`,
        });
      } else {
        markdownFilesToScan.add(readmeAbs);
      }
    }
  }

  // 2. Every registered/excluded app has README.md + usage guide
  const appDirs = collectAppDirectories(root);
  for (const appRel of appDirs) {
    const appAbs = join(root, appRel);
    const readmeAbs = join(appAbs, 'README.md');
    checksRun += 1;
    if (!isNonEmptyFile(readmeAbs)) {
      findings.push({
        check: 'app-readme',
        file: `${appRel}/README.md`,
        message: `La app ${appRel} no tiene README.md no vacío.`,
      });
    } else {
      markdownFilesToScan.add(readmeAbs);
    }

    const guideSubpath = APP_USAGE_GUIDE_OVERRIDES[appRel] ?? 'docs/uso.md';
    const guideAbs = join(appAbs, guideSubpath);
    checksRun += 1;
    if (!isNonEmptyFile(guideAbs)) {
      findings.push({
        check: 'app-usage-guide',
        file: `${appRel}/${guideSubpath}`,
        message: `La app ${appRel} no tiene guía de uso no vacía en ${guideSubpath}.`,
      });
    } else {
      markdownFilesToScan.add(guideAbs);
    }

    const standaloneReadmeAbs = join(appAbs, 'standalone', 'README.md');
    if (existsSync(standaloneReadmeAbs)) {
      markdownFilesToScan.add(standaloneReadmeAbs);
    }
    const sourceReadmeAbs = join(appAbs, 'source', 'README.md');
    if (existsSync(sourceReadmeAbs)) {
      markdownFilesToScan.add(sourceReadmeAbs);
    }
  }

  // Gather root and core docs for syntax & image validation
  for (const rootDoc of [
    'README.md',
    'README-PUBLIC.md',
    'ARCHITECTURE.md',
    'GETTING-STARTED.md',
    'QUICK-START.md',
  ]) {
    const abs = join(root, rootDoc);
    if (existsSync(abs)) markdownFilesToScan.add(abs);
  }
  for (const dirRel of ['docs', 'docs/status', 'docs/technical']) {
    for (const f of listImmediateMarkdown(join(root, dirRel))) {
      markdownFilesToScan.add(f);
    }
  }
  const assetsReadme = join(root, 'docs', 'assets', 'README.md');
  if (existsSync(assetsReadme)) markdownFilesToScan.add(assetsReadme);

  // 3 & 4. Code fence closure and local relative image resolution
  const sortedDocs = [...markdownFilesToScan].sort();
  for (const docAbs of sortedDocs) {
    const docRel = toPosix(relative(root, docAbs));
    const content = readFileSync(docAbs, 'utf-8');

    checksRun += 1;
    const unclosedLine = findUnclosedFenceLine(content);
    if (unclosedLine !== null) {
      findings.push({
        check: 'unclosed-code-fence',
        file: docRel,
        message: `Bloque de código Markdown abierto en línea ${unclosedLine} sin cierre.`,
      });
    }

    const images = extractLocalMarkdownImages(content);
    for (const img of images) {
      checksRun += 1;
      const remap = STANDALONE_IMAGE_REMAPS[docRel]?.[img.target];
      const targetAbs = remap ? resolve(root, remap) : resolve(dirname(docAbs), img.target);
      if (!existsSync(targetAbs)) {
        findings.push({
          check: 'broken-image',
          file: `${docRel}:${img.line}`,
          message: `Imagen relativa inexistente: ${img.target}`,
        });
      }
    }
  }

  // 5. Standalone and public leak guard
  const leakTargets: Array<{ rel: string; isStandaloneApp: boolean }> = [
    { rel: 'README-PUBLIC.md', isStandaloneApp: false },
  ];
  for (const appRel of appDirs) {
    for (const candidate of [`${appRel}/standalone/README.md`, `${appRel}/source/README.md`]) {
      if (existsSync(join(root, candidate))) {
        leakTargets.push({ rel: candidate, isStandaloneApp: true });
      }
    }
  }

  for (const target of leakTargets) {
    const abs = join(root, target.rel);
    if (!existsSync(abs)) continue;
    const content = readFileSync(abs, 'utf-8');
    const patterns = target.isStandaloneApp
      ? [...COMMON_LEAK_PATTERNS, ...STANDALONE_ONLY_LEAK_PATTERNS]
      : COMMON_LEAK_PATTERNS;

    for (const { label, pattern } of patterns) {
      checksRun += 1;
      if (pattern.test(content)) {
        findings.push({
          check: 'standalone-leak',
          file: target.rel,
          message: `Superficie externa/standalone contiene referencia interna del stack: "${label}".`,
        });
      }
    }
  }

  // 6. Standalone installer SHA-256 version alignment
  for (const spec of STANDALONE_VERSION_CHECKS) {
    const readmeAbs = join(root, spec.readmeRel);
    const pkgAbs = join(root, spec.pkgRel);
    if (!existsSync(readmeAbs) || !existsSync(pkgAbs)) continue;

    checksRun += 1;
    const pkg = readJsonOrThrow<PackageJsonVersion>(pkgAbs);
    const version = pkg.version?.trim();
    if (!version) {
      findings.push({
        check: 'standalone-version',
        file: spec.pkgRel,
        message: `Falta campo "version" en ${spec.pkgRel}.`,
      });
      continue;
    }

    const content = readFileSync(readmeAbs, 'utf-8');
    const expectedFilename = `${spec.installerPrefix}${version}-Windows-x64.exe`;
    if (!content.includes(expectedFilename)) {
      findings.push({
        check: 'standalone-version',
        file: spec.readmeRel,
        message: `Se esperaba el instalador "${expectedFilename}" (según ${spec.pkgRel} v${version}).`,
      });
    }
  }

  // 7. Declarative visual diagrams freshness (NORM-VISUAL-DOCS-001)
  const visualReport = checkVisualFreshness(root);
  checksRun += Math.max(visualReport.checked, 1);
  for (const vf of visualReport.findings) {
    findings.push({
      check: 'visual-freshness',
      file: vf.file,
      message: vf.message,
    });
  }

  return {
    ok: findings.length === 0,
    checkedFiles: sortedDocs.length,
    checksRun,
    findings,
  };
}

function main(): void {
  const asJson = process.argv.includes('--json');
  const report = runDocsQualityGate(process.cwd());

  if (asJson) {
    console.log(JSON.stringify(report, null, 2));
  } else if (report.ok) {
    console.log(
      `[docs:quality] OK — ${report.checkedFiles} archivos revisados, ${report.checksRun} comprobaciones, 0 hallazgos.`,
    );
  } else {
    console.error(
      `[docs:quality] FAIL — ${report.findings.length} hallazgos en ${report.checkedFiles} archivos:`,
    );
    for (const f of report.findings) {
      console.error(`  - [${f.check}] ${f.file}: ${f.message}`);
    }
  }

  process.exit(report.ok ? 0 : 1);
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main();
}
