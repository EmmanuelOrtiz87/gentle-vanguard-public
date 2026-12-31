import { existsSync, globSync, readFileSync } from 'node:fs';
import ts from 'typescript';

export interface Suite {
  name: string;
  engine: 'node' | 'vitest';
  files: string[];
  timeout: number;
  exclusiveGroup?: string;
  config?: string;
}

const scanner = 'tests/unit/secret-scanner.test.ts';
const pattern = '*.{test,spec}.{ts,js,tsx,jsx,cts,mts,cjs,mjs}';
const exclude = [
  '**/.tmp/**',
  '**/node_modules/**',
  '**/dist/**',
  '**/.session/**',
  '**/.runtime/**',
];

function testFiles(root: string): string[] {
  return globSync(`${root}/**/${pattern}`, { exclude })
    .map((file) => file.replaceAll('\\', '/'))
    .sort();
}

/** A newly added suite must be assigned to an engine before --all can pass. */
export function assertCompleteInventory(suites: Suite[], inventory: string[]): void {
  const missing = new Set(inventory);
  for (const { files } of suites) {
    for (const file of files) {
      if (!missing.delete(file)) throw new Error(`Duplicate or missing test file: ${file}`);
    }
  }
  if (missing.size > 0) throw new Error(`Unscheduled test files: ${[...missing].join(', ')}`);
}

// Bound both process startup cost and Windows command-line length. Leave ample
// room for the executable, loader and quoted arguments passed to CreateProcess.
function batches(files: string[]): string[][] {
  const result: string[][] = [];
  let batch: string[] = [];
  let size = 0;
  for (const file of files) {
    const length = file.length + 3;
    if (length > 8000) throw new Error(`Test path too long: ${file}`);
    if (batch.length >= 20 || size + length > 8000) {
      result.push(batch);
      batch = [];
      size = 0;
    }
    batch.push(file);
    size += length;
  }
  if (batch.length) result.push(batch);
  return result;
}

function directory(
  folder: string,
  name: string,
  timeout: number,
  exclusiveGroup?: string,
): Suite[] {
  const files = testFiles(`tests/${folder}`).filter((file) => file !== scanner);
  if (!files.length) throw new Error(`No tests found in tests/${folder}`);

  const byEngine: Record<Suite['engine'], string[]> = { node: [], vitest: [] };
  for (const file of files) {
    // A fixture mentioning the Vitest CLI does not make its parent a Vitest test.
    const source = readFileSync(file, 'utf8');
    const usesVitest =
      source.includes('vitest') &&
      ts.preProcessFile(source, true, true).importedFiles.some((dep) => dep.fileName === 'vitest');
    byEngine[usesVitest ? 'vitest' : 'node'].push(file);
  }
  const suites: Suite[] = [];
  for (const engine of ['node', 'vitest'] as const) {
    const groups = batches(byEngine[engine]);
    groups.forEach((files, index) => {
      const label = engine === 'vitest' ? `${name} (Vitest)` : name;
      suites.push({
        name: groups.length > 1 ? `${label} ${index + 1}/${groups.length}` : label,
        engine,
        files,
        timeout,
        exclusiveGroup,
      });
    });
  }
  return suites;
}

export function discoverSuites(options: { quick: boolean; all: boolean }): Suite[] {
  const suites = [
    ...directory('config', 'Config Tests', 60_000),
    ...directory('workflows', 'Workflow Tests', 60_000),
  ];
  if (options.quick) return suites;

  suites.push(
    {
      name: 'Secret Scanner Tests',
      engine: 'node',
      files: [scanner],
      timeout: 90_000,
      exclusiveGroup: 'process-heavy',
    },
    ...directory('unit', 'Unit Tests', 90_000, 'process-heavy'),
    ...directory('security', 'Security Tests', 90_000, 'process-heavy'),
    ...directory('integration', 'Integration Tests', 120_000, 'integration'),
  );
  if (options.all) {
    const config = 'vitest.eval.config.ts';
    if (!existsSync(config)) throw new Error(`Missing Vitest config: ${config}`);
    for (const suite of directory('eval', 'Eval Tests', 180_000, 'process-heavy')) {
      if (suite.engine === 'vitest') suite.config = config;
      // The build and the root typecheck have their own subprocess deadlines.
      // Isolate the build without increasing the existing evaluation budget.
      const dashboard = 'tests/eval/dashboard-build.test.ts';
      if (suite.files.includes(dashboard)) {
        suites.push({ ...suite, name: 'Dashboard Build Eval', files: [dashboard] });
        suite.files = suite.files.filter((file) => file !== dashboard);
      }
      if (suite.files.length) suites.push(suite);
    }
    suites.push(
      ...directory('skills', 'Skills Tests', 120_000),
      ...directory('delegation', 'Delegation Tests', 120_000, 'process-heavy'),
      ...directory('e2e', 'E2E Tests', 120_000, 'process-heavy'),
      ...directory('smoke', 'Smoke Tests', 180_000, 'process-heavy'),
      {
        name: 'GGA Local Tests',
        engine: 'node',
        files: ['tests/gga-comprehensive.test.ts'],
        timeout: 120_000,
      },
    );
    assertCompleteInventory(suites, testFiles('tests'));
  }
  return suites;
}
