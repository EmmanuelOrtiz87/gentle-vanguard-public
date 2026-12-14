import { describe, it } from 'node:test';
import assert from 'node:assert';
import {
  existsSync,
  readFileSync,
  readdirSync,
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  utimesSync,
  rmSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { runNpxTsxSync } from '../../src/core/run-command.js';

const ROOT = resolve(import.meta.dirname, '..', '..');
const CANONICAL = resolve(ROOT, 'src', 'core', 'health-check.ts');

describe('health-check single source', () => {
  it('accepts an unchanged index verified today and rejects expired verification in a fresh process', () => {
    const dir = mkdtempSync(join(tmpdir(), 'gv-health-embeddings-'));
    try {
      for (const file of [
        '.atl/skill-embeddings.json',
        'src/skills/skill-embedder.ts',
        'src/ml/ml-router.ts',
      ]) {
        mkdirSync(resolve(dir, file, '..'), { recursive: true });
        writeFileSync(
          join(dir, file),
          file.endsWith('.json') ? JSON.stringify({ skills: [{}] }) : '',
        );
      }
      const old = new Date(Date.now() - 72 * 3600000);
      utimesSync(join(dir, '.atl/skill-embeddings.json'), old, old);
      const metadata = join(dir, '.atl/skill-meta.json');
      writeFileSync(metadata, JSON.stringify({ lastBuilt: new Date().toISOString() }));
      const fresh = runNpxTsxSync(CANONICAL, ['--component', 'ml'], { cwd: dir });
      assert.strictEqual(fresh.status, 0, fresh.stdout + fresh.stderr);
      assert.match(fresh.stdout, /1 skills indexed/);
      writeFileSync(metadata, JSON.stringify({ lastBuilt: old.toISOString() }));
      const expired = runNpxTsxSync(CANONICAL, ['--component', 'ml'], { cwd: dir });
      assert.strictEqual(expired.status, 1, expired.stdout + expired.stderr);
      assert.match(expired.stdout, /72\.0 hours old/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it('canonical exists', () => {
    assert.ok(existsSync(CANONICAL));
  });

  it('no health-check fork survives in src/core', () => {
    const forks = readdirSync(resolve(ROOT, 'src', 'core')).filter((name) =>
      /^health-check-.+\.ts$/.test(name),
    );
    assert.deepStrictEqual(forks, []);
  });

  it('npm scripts point to the canonical file', () => {
    const pkg = JSON.parse(readFileSync(resolve(ROOT, 'package.json'), 'utf8')) as {
      scripts: Record<string, string>;
    };
    assert.strictEqual(pkg.scripts['health:check'], 'npx tsx src/core/health-check.ts');
    assert.strictEqual(
      pkg.scripts['health:check:quiet'],
      'npx tsx src/core/health-check.ts --quiet',
    );
    assert.strictEqual(pkg.scripts['health:check:fast'], undefined);
  });

  it('keeps parallel execution and incremental compile wiring', () => {
    const src = readFileSync(CANONICAL, 'utf8');
    assert.match(src, /PARALLEL_COMPONENTS/);
    assert.match(src, /--incremental/);
    assert.match(src, /tsc-health\.tsbuildinfo/);
  });

  it('no source references the dead path src/health-check.ts', () => {
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === 'node_modules') continue;
        const full = join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(full);
        } else if (entry.name.endsWith('.ts')) {
          const text = readFileSync(full, 'utf8');
          if (/'src',\s*'health-check\.ts'|"src\/health-check\.ts"/.test(text)) {
            offenders.push(full.slice(ROOT.length + 1));
          }
        }
      }
    };
    walk(resolve(ROOT, 'src'));
    assert.deepStrictEqual(offenders, []);
  });
});
