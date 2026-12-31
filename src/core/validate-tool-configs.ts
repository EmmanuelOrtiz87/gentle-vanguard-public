#!/usr/bin/env node
/**
 * Validate Tool Configs — validates tool configuration files against known schemas.
 * TS migration of scripts/utilities/config/validate-tool-configs.ps1
 */

import { readJsonOrThrow } from './json-io.js';
import * as fs from 'fs';
import * as path from 'path';
import { pathToFileURL } from 'url';

const ROOT = path.resolve(process.cwd());

// Schema definitions — known valid properties per tool config
const SCHEMAS: Record<string, string[]> = {
  'opencode.json': [
    '$schema',
    'agent',
    'attachment',
    'autoshare',
    'autoupdate',
    'command',
    'compaction',
    'default_agent',
    'disabled_providers',
    'enabled_providers',
    'enterprise',
    'experimental',
    'formatter',
    'instructions',
    'layout',
    'logLevel',
    'lsp',
    'mcp',
    'mode',
    'model',
    'permission',
    'plugin',
    'provider',
    'reference',
    'references',
    'server',
    'share',
    'shell',
    'skills',
    'small_model',
    'snapshot',
    'tools',
    'tool_output',
    'username',
    'watcher',
  ],
};

/** Validate a JSON config file against known valid properties */
function testConfigFile(
  configPath: string,
  validProps: string[],
  label: string,
  fix: boolean,
  quiet: boolean,
): boolean {
  const fullPath = path.resolve(ROOT, configPath);
  if (!fs.existsSync(fullPath)) {
    if (!quiet) console.log(`SKIP: ${label} (${configPath} not found)`);
    return true;
  }

  try {
    const raw = fs.readFileSync(fullPath, 'utf-8');
    const config = JSON.parse(raw);
    const props = Object.keys(config);
    const unknown = props.filter((p) => !validProps.includes(p));

    if (unknown.length > 0) {
      console.log(`WARN: ${label} — propiedades no estándar (ignoradas por la herramienta):`);
      for (const u of unknown) {
        console.log(`  - ${u}`);
      }

      if (fix) {
        const lines = raw.split('\n');
        const filtered = lines.filter((line) => {
          const trimmed = line.trim();
          return !unknown.some((u) => trimmed.startsWith(`"${u}"`));
        });
        fs.writeFileSync(fullPath, filtered.join('\n'), 'utf-8');
        console.log(`  → FIXED: removed from ${configPath}`);
      }
      return true;
    }

    if (!quiet) console.log(`PASS: ${label}`);
    return true;
  } catch (err) {
    console.log(`ERR: ${label} — ${err instanceof Error ? err.message : String(err)}`);
    return false;
  }
}

function main(): number {
  const quiet = process.argv.includes('--quiet') || process.argv.includes('-Quiet');
  const fix = process.argv.includes('--fix') || process.argv.includes('-Fix');

  let exitCode = 0;

  console.log('╔══════════════════════════════════════════════════╗');
  console.log('║  validate-tool-configs — Multi-Tool Validator   ║');
  console.log('╚══════════════════════════════════════════════════╝');
  console.log('');

  // Validate each schema-defined config
  for (const [configPath, validProps] of Object.entries(SCHEMAS)) {
    const ok = testConfigFile(configPath, validProps, configPath, fix, quiet);
    if (!ok) exitCode = 1;
  }

  const ids = ['opencode', 'codex', 'minimax', 'vscode', 'antigravity'];
  for (const file of fs.readdirSync(path.join(ROOT, 'config'))) {
    if (/^tool-.*\.json$/i.test(file) && !ids.some((id) => file === 'tool-' + id + '.json')) {
      console.error('Unsupported tool profile ' + file);
      exitCode = 1;
    }
  }
  for (const id of ids) {
    const file = path.join(ROOT, 'config', 'tool-' + id + '.json');
    if (readJsonOrThrow<{ tool: string }>(file).tool !== id) {
      console.error('Invalid tool profile ' + id);
      exitCode = 1;
    }
  }
  // Summary
  console.log('');
  if (exitCode === 0) {
    console.log('RESULT: ALL PASS — OpenCode y cinco identificadores de perfil verificados');
  } else {
    console.log('RESULT: FAIL — algunos tool configs tienen errores estructurales');
    console.log('INFO: Las props no estándar son ignoradas silenciosamente por las herramientas.');
    console.log('      Usa --fix para removerlas automáticamente.');
  }

  return exitCode;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(main());
}
