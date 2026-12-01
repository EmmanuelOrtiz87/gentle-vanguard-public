#!/usr/bin/env node
/**
 * Runs the `tests/unit` suite with the node:test runner, skipping the specs that
 * are written for vitest.
 *
 * Why this exists: `tests/unit/*.test.ts` mixes two frameworks. The public-web
 * specs (`catalog-card`, `landing-*`, `public-web-*`) import `vitest`; handing
 * them to `node --test` makes the loader fail and the whole suite go red even
 * though every real assertion passes. Those specs are covered by the `web-check`
 * delivery-gate check (`vitest run --config vitest.public-web.config.ts`), which
 * is how CI splits them too.
 *
 * Rule: a spec is vitest if it imports from 'vitest' in its header. Everything
 * else runs under node:test.
 *
 * No file silently disappears from every suite: the skipped list is printed
 * AND cross-checked against the web-check config's `include` array. A vitest
 * spec missing from that array exits non-zero here — measured 2026-11-30:
 * `kb-session-summary`, `public-source-boundary` and `public-readback` were
 * skipped by node:test and absent from web-check, so nothing ran them.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..', '..');
const UNIT_DIR = join(ROOT, 'tests', 'unit');
const WEB_CONFIG = join(ROOT, 'vitest.public-web.config.ts');
const VITEST_IMPORT = /\bfrom\s+['"]vitest['"]/;

/** Basenames declared in the web-check config's `include` array. */
function webCoveredSpecs(): Set<string> {
  const config = readFileSync(WEB_CONFIG, 'utf-8');
  const included = new Set<string>();
  for (const match of config.matchAll(/'([^']+\.test\.ts)'/g)) {
    included.add(match[1].split('/').pop()!);
  }
  return included;
}

const files = readdirSync(UNIT_DIR)
  .filter((name) => name.endsWith('.test.ts'))
  .sort();

const nodeSpecs: string[] = [];
const vitestSpecs: string[] = [];
for (const name of files) {
  const header = readFileSync(join(UNIT_DIR, name), 'utf-8').slice(0, 4000);
  (VITEST_IMPORT.test(header) ? vitestSpecs : nodeSpecs).push(name);
}

console.log(
  `[unit] node:test ${nodeSpecs.length} file(s) · vitest ${vitestSpecs.length} skipped (covered by web-check)`,
);
if (vitestSpecs.length > 0) {
  console.log(`[unit] skipped vitest specs: ${vitestSpecs.join(', ')}`);
}

const covered = webCoveredSpecs();
const uncovered = vitestSpecs.filter((name) => !covered.has(name));
if (uncovered.length > 0) {
  console.error(
    `[unit] specs vitest SIN suite: ${uncovered.join(', ')} — node:test los salta y ` +
      'web-check no los incluye. Convertilos a node:test o agregalos a vitest.public-web.config.ts.',
  );
  process.exit(2);
}

if (nodeSpecs.length === 0) {
  console.error('[unit] no node:test specs found — refusing to report a green suite');
  process.exit(2);
}

const result = spawnSync(
  process.execPath,
  ['--import', 'tsx', '--test', ...nodeSpecs.map((name) => join('tests', 'unit', name))],
  { cwd: ROOT, stdio: 'inherit', windowsHide: true },
);

process.exit(result.status ?? 1);
