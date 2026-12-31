#!/usr/bin/env node

import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { scanText, type SecretMatch } from './secret-scanner.js';
import { isIgnoredFile, loadConfig } from './secret-scanner/config.js';

interface CliArgs {
  base?: string;
  head?: string;
  staged: boolean;
}

function parseArgs(argv: string[]): CliArgs {
  const result: CliArgs = { staged: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--staged') result.staged = true;
    if (arg === '--base') result.base = argv[++i];
    if (arg === '--head') result.head = argv[++i];
  }
  return result;
}

function gitDiff(args: CliArgs): string {
  // --no-textconv: el textconv global (astextplain) muere con "unsupported
  // filetype" en entregables binarios (.doc/.docx) y mata el diff entero
  // (incidente 2026-11-14: bloqueó todo push con los ejemplos de migración).
  const diffArgs = [
    '-c',
    'core.quotePath=false',
    'diff',
    '--no-color',
    '--src-prefix=a/',
    '--dst-prefix=b/',
    '--no-ext-diff',
    '--no-textconv',
    '--unified=0',
  ];
  if (args.base) {
    if (/^0+$/.test(args.base)) {
      diffArgs.push('--root', args.head ?? 'HEAD');
    } else {
      diffArgs.push(args.base, args.head ?? 'HEAD');
    }
  } else if (args.staged) {
    diffArgs.push('--cached');
  }
  return execFileSync('git', diffArgs, {
    encoding: 'utf8',
    maxBuffer: 20 * 1024 * 1024,
    windowsHide: true, // procesos-ocultos: no console allocation when run from hidden daemons
  });
}

function addedContent(diff: string): Map<string, string> {
  const files = new Map<string, string[]>();
  let current: string | null | undefined;
  let inHunk = false;
  for (const line of diff.split('\n')) {
    if (line.startsWith('diff --git ')) {
      current = undefined;
      inHunk = false;
      continue;
    }
    if (line.startsWith('@@ ')) {
      if (current === undefined) throw Error('Missing Git destination header');
      inHunk = true;
      continue;
    }
    if (!inHunk && line.startsWith('+++ ')) {
      if (line === '+++ /dev/null') {
        current = null;
        continue;
      }
      // Git appends a tab to unquoted filenames containing spaces.
      const header = line.match(/^\+\+\+ b\/([^\t\r\n]+)\t?$/);
      if (!header) throw Error('Unsupported Git destination header');
      current = header[1];
      if (!files.has(current)) files.set(current, []);
      continue;
    }
    if (line.startsWith('+')) {
      if (!current) throw Error('Added line without a Git destination');
      files.get(current)?.push(line.slice(1));
    }
  }
  return new Map([...files].map(([file, lines]) => [file, lines.join('\n')]));
}

function formatFinding(file: string, match: SecretMatch): string {
  return `- ${file}:${match.line} ${match.pattern.name} [${match.pattern.risk}]`;
}

/**
 * Escanea el contenido agregado del push aplicando las excepciones DECLARADAS
 * en `config/secret-scanner.json` (`ignoreFiles`: placeholders canonicos de
 * docs embebidos). Sin esto el gate bloquea por contenido que la politica ya
 * aprobo — el espejo bloqueante no puede ser mas estricto que el canon.
 */
export function scanAddedContent(
  files: Map<string, string>,
  ignoreFiles: string[] = [],
): { findings: string[]; skipped: string[] } {
  const findings: string[] = [];
  const skipped: string[] = [];
  for (const [file, content] of files) {
    if (isIgnoredFile(file, ignoreFiles)) {
      skipped.push(file);
      continue;
    }
    for (const match of scanText(content, { patterns: 'all' })) {
      findings.push(formatFinding(file, match));
    }
  }
  return { findings, skipped };
}

function main(): number {
  const args = parseArgs(process.argv.slice(2));
  let files: Map<string, string>;
  try {
    files = addedContent(gitDiff(args));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[secret-scan-gate] unable to read git diff: ${message}`);
    return 2;
  }

  const { findings, skipped } = scanAddedContent(files, loadConfig().ignoreFiles);
  if (skipped.length > 0) {
    console.log(
      `[secret-scan-gate] omitidos por excepcion declarada (config/secret-scanner.json → ignoreFiles): ${skipped.join(', ')}`,
    );
  }

  if (findings.length > 0) {
    console.error('[secret-scan-gate] secret-like content found in added lines:');
    for (const finding of findings) console.error(finding);
    console.error(
      '[secret-scan-gate] Values are intentionally not printed. Remove or rotate the credential.',
    );
    return 1;
  }

  console.log('[secret-scan-gate] no secret-like content found in added lines');
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(main());
}

export { addedContent, main as secretScanGate };
