#!/usr/bin/env node

/**
 * kb-curate.ts — curación del inbox de knowledge-base (patrón "LLM wiki", Karpathy).
 *
 * POR QUÉ (auditoría 2026-11-29): knowledge-base/00-inbox era un sumidero — 1.388 notas
 * espejo de Engram acumuladas sin salida, con el proceso de curación declarado en
 * knowledge-base/SKILL.md ("revisar inbox diario") pero sin herramienta que lo ejecute.
 * Este módulo cierra el circuito: clasifica cada nota por frontmatter, la mueve a la
 * carpeta del esquema declarado y regenera el index.md de cada carpeta tocada, con
 * wikilinks [[...]] para que el grafo de Obsidian deje de estar vacío.
 *
 * Las notas son espejo regenerable (fuente de verdad: Engram) — moverlas no pierde
 * conocimiento y el sync no las recrea (skip por existencia de archivo). Los tipos que
 * la clasificación no reconoce quedan en inbox: ahí decide el humano, no el script.
 *
 * USO
 *   npm run kb:curate            → dry-run (reporte sin mover nada)
 *   npm run kb:curate -- --apply → ejecuta la curación
 */

import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ROOT } from '../core/repo-root.js';

export const KB_FOLDER_BY_KIND = {
  architecture: '02-architecture',
  sessions: '04-sessions',
  research: '05-research',
  archive: '07-archive',
} as const;

export type CurateKind = keyof typeof KB_FOLDER_BY_KIND;

const ARCHITECTURE_TYPES = new Set(['architecture', 'decision']);
const RESEARCH_TYPES = new Set(['bugfix', 'pattern', 'discovery', 'learning', 'config']);

export interface CurateReport {
  dryRun: boolean;
  inboxBefore: number;
  inboxAfter: number;
  moved: number;
  conflicts: number;
  duplicatesRemoved: number;
  duplicatesUntracked: number;
  divergent: number;
  superseded: number;
  unresolved: number;
  byKind: Record<CurateKind, number>;
  indexesWritten: string[];
}

export type DedupDecision = 'remove-duplicate' | 'keep-untracked-duplicate' | 'keep-divergent';

/** Fecha de export del footer de sync (`*Imported from Engram on YYYY-MM-DD*`). */
export function exportDate(content: string): string {
  const match = /\*Imported from Engram on (\d{4}-\d{2}-\d{2})\*/.exec(content);
  return match ? match[1] : '';
}

/**
 * Lint de duplicados (patrón wiki): una copia del inbox idéntica a la del destino es
 * redundante y se puede quitar — pero SOLO si está git-tracked (recuperable).
 * Divergentes y untracked se conservan: ahí decide el humano (guardrail de destrucción).
 */
export function dedupDecision(
  inboxContent: string,
  destContent: string,
  tracked: boolean,
): DedupDecision {
  if (normalizeForCompare(inboxContent) !== normalizeForCompare(destContent))
    return 'keep-divergent';
  return tracked ? 'remove-duplicate' : 'keep-untracked-duplicate';
}

/** Normaliza para comparar: el footer de sync cambia en cada re-export, el contenido no. */
export function normalizeForCompare(content: string): string {
  return content.replace(/\*Imported from Engram on [0-9-]+\*/g, '').replace(/\s+$/, '');
}

/** Archivos de 00-inbox versionados en git (Set de nombres). Falla abierta: Set vacío. */
function loadTrackedInboxFiles(repoRoot: string): Set<string> {
  try {
    const out = execFileSync('git', ['ls-files', '--', 'knowledge-base/00-inbox'], {
      cwd: repoRoot,
      windowsHide: true,
      encoding: 'utf-8',
    });
    return new Set(
      out
        .split(/\r?\n/)
        .filter(Boolean)
        .map((p) => p.split(/[\\/]/).pop() ?? p),
    );
  } catch {
    return new Set();
  }
}

/** Extrae `key: value` del bloque frontmatter (formato plano que escribe kb:sync). */
export function parseFrontmatter(content: string): Record<string, string> {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(content);
  if (!match) return {};
  const fields: Record<string, string> = {};
  for (const line of match[1].split(/\r?\n/)) {
    const idx = line.indexOf(':');
    if (idx > 0) fields[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
  }
  return fields;
}

/**
 * Clasificación determinista según el esquema declarado en knowledge-base/SKILL.md.
 * Devuelve null cuando no hay señal suficiente: la nota permanece en inbox.
 */
export function classifyNote(filename: string, content: string): CurateKind | null {
  const fm = parseFrontmatter(content);
  if (filename.startsWith('session-') || fm.session_id) return 'sessions';
  const type = (fm.type ?? '').toLowerCase();
  if (ARCHITECTURE_TYPES.has(type)) return 'architecture';
  if (RESEARCH_TYPES.has(type)) return 'research';
  if (type) return 'archive';
  return null;
}

function noteTitle(content: string, filename: string): string {
  const heading = /^#\s+(.+)$/m.exec(content);
  const title = (heading ? heading[1] : filename.replace(/\.md$/, '')).trim();
  return title.length > 90 ? `${title.slice(0, 87)}...` : title;
}

function noteDate(content: string): string {
  return parseFrontmatter(content).created ?? '';
}

/** Regenera el index.md de una carpeta del vault con wikilinks Obsidian. */
export function writeFolderIndex(kbRoot: string, folder: string): string {
  const dir = join(kbRoot, folder);
  const entries: Array<{ link: string; title: string; date: string }> = [];
  for (const file of readdirSync(dir)) {
    if (!file.endsWith('.md') || file === 'index.md') continue;
    const content = readFileSync(join(dir, file), 'utf-8');
    entries.push({
      link: file.replace(/\.md$/, ''),
      title: noteTitle(content, file),
      date: noteDate(content),
    });
  }
  entries.sort((a, b) => (b.date > a.date ? 1 : -1));
  const lines = [
    '---',
    `generated: ${new Date().toISOString()}`,
    `count: ${entries.length}`,
    '---',
    '',
    `# Índice — ${folder}`,
    '',
    ...entries.map(
      (e) => `- [[${e.link}]] — ${e.title}${e.date ? ` (${e.date.slice(0, 10)})` : ''}`,
    ),
    '',
  ];
  const indexPath = join(dir, 'index.md');
  writeFileSync(indexPath, lines.join('\n'), 'utf-8');
  return `${folder}/index.md`;
}

export async function curateInbox(
  options: { apply?: boolean; root?: string; dedup?: boolean; supersede?: boolean } = {},
): Promise<CurateReport> {
  const kbRoot = join(options.root ?? ROOT, 'knowledge-base');
  const inbox = join(kbRoot, '00-inbox');
  if (!existsSync(inbox)) {
    throw new Error(`no existe ${inbox} — corré kb:sync primero`);
  }
  const dryRun = options.apply !== true;
  const dedup = options.dedup === true;
  const byKind: Record<CurateKind, number> = {
    architecture: 0,
    sessions: 0,
    research: 0,
    archive: 0,
  };
  const touchedFolders = new Set<string>();
  let moved = 0;
  let conflicts = 0;
  let duplicatesRemoved = 0;
  let duplicatesUntracked = 0;
  let divergent = 0;
  let superseded = 0;
  let unresolved = 0;
  const files = readdirSync(inbox).filter((f) => f.endsWith('.md') && f !== 'index.md');
  const inboxBefore = files.length;
  const tracked = loadTrackedInboxFiles(options.root ?? ROOT);

  for (const file of files) {
    const inboxPath = join(inbox, file);
    const content = readFileSync(inboxPath, 'utf-8');
    const kind = classifyNote(file, content);
    if (!kind) continue;
    const targetDir = join(kbRoot, KB_FOLDER_BY_KIND[kind]);
    const target = join(targetDir, file);
    if (existsSync(target)) {
      const destContent = readFileSync(target, 'utf-8');
      const decision = dedupDecision(content, destContent, tracked.has(file));
      if (decision === 'remove-duplicate' && !dryRun && dedup) rmSync(inboxPath, { force: true });
      if (decision === 'remove-duplicate') {
        duplicatesRemoved += 1;
      } else if (decision === 'keep-untracked-duplicate') {
        duplicatesUntracked += 1;
      } else if (options.supersede === true) {
        // Triage determinista de divergentes: SOLO si la copia de inbox es una export
        // más fresca gana y actualiza el destino; si es más vieja, el destino ya está
        // al día y la copia se descarta. Igual fecha o fecha ausente → triage humano.
        // (Ambas copias son regenerables y los destinos son git-tracked.)
        const inDate = exportDate(content);
        const destDate = exportDate(destContent);
        if (inDate && destDate && inDate !== destDate) {
          if (!dryRun) {
            if (inDate > destDate) writeFileSync(target, content, 'utf-8');
            rmSync(inboxPath, { force: true });
          }
          superseded += 1;
        } else {
          unresolved += 1;
        }
      } else {
        divergent += 1;
      }
      conflicts += 1;
      continue;
    }
    if (!dryRun) {
      mkdirSync(targetDir, { recursive: true });
      renameSync(inboxPath, target);
    }
    byKind[kind] += 1;
    moved += 1;
    touchedFolders.add(KB_FOLDER_BY_KIND[kind]);
  }

  const indexesWritten: string[] = [];
  if (!dryRun) {
    for (const folder of touchedFolders) indexesWritten.push(writeFolderIndex(kbRoot, folder));
    if (moved > 0 || touchedFolders.size > 0 || (dedup && duplicatesRemoved > 0)) {
      indexesWritten.push(writeFolderIndex(kbRoot, '00-inbox'));
    }
  }

  const inboxAfter = dryRun
    ? inboxBefore - moved - (dedup ? duplicatesRemoved : 0)
    : readdirSync(inbox).filter((f) => f.endsWith('.md') && f !== 'index.md').length;
  return {
    dryRun,
    inboxBefore,
    inboxAfter,
    moved,
    conflicts,
    duplicatesRemoved,
    duplicatesUntracked,
    divergent,
    superseded,
    unresolved,
    byKind,
    indexesWritten,
  };
}

function printReport(report: CurateReport): void {
  const mode = report.dryRun ? 'DRY-RUN (nada movido; usá --apply)' : 'APLICADO';
  console.log(`[kb-curate] ${mode}`);
  console.log(`  inbox: ${report.inboxBefore} → ${report.inboxAfter}`);
  console.log(
    `  movidas: ${report.moved} (arch: ${report.byKind.architecture}, sesiones: ${report.byKind.sessions}, research: ${report.byKind.research}, archivo: ${report.byKind.archive})`,
  );
  console.log(
    `  duplicados del inbox: ${report.duplicatesRemoved} idénticos-tracked (removibles), ${report.duplicatesUntracked} untracked (conservados), ${report.divergent} divergentes`,
  );
  console.log(
    `  divergentes con --supersede: ${report.superseded} resueltas por fecha de export (fresca gana), ${report.unresolved} sin fecha comparable (triage humano)`,
  );
  for (const idx of report.indexesWritten) console.log(`  index: ${idx}`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const apply = process.argv.includes('--apply');
  const dedup = process.argv.includes('--dedup');
  const supersede = process.argv.includes('--supersede');
  curateInbox({ apply, dedup, supersede })
    .then((report) => {
      printReport(report);
      process.exit(0);
    })
    .catch((err: Error) => {
      console.error(`[kb-curate] FATAL: ${err.message}`);
      process.exit(1);
    });
}
