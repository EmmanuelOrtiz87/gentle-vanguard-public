import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  checkExportLeaks,
  diffDirectories,
  listRelativeFiles,
  syncTree,
} from '../../src/ops/connect-sync.js';

function writeFile(root: string, rel: string, content: string): void {
  const abs = join(root, rel);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, content, 'utf-8');
}

describe('connect-sync helpers', () => {
  it('computes added, modified, removed, and unchanged files while ignoring .git and .runtime', () => {
    const base = mkdtempSync(join(tmpdir(), 'gv-connect-sync-'));
    const src = join(base, 'src');
    const dst = join(base, 'dst');
    try {
      writeFile(src, 'README.md', 'new readme\n');
      writeFile(src, 'same.txt', 'equal\n');
      writeFile(src, 'docs/new.md', 'added\n');

      writeFile(dst, '.git/HEAD', 'ref: refs/heads/main\n');
      writeFile(dst, '.runtime/temp.log', 'runtime\n');
      writeFile(dst, 'package-lock.json', '{}\n');
      writeFile(dst, 'README.md', 'old readme\n');
      writeFile(dst, 'same.txt', 'equal\n');
      writeFile(dst, 'stale/old.txt', 'obsolete\n');

      const diff = diffDirectories(src, dst);
      assert.deepEqual(diff.added, ['docs/new.md']);
      assert.deepEqual(diff.modified, ['README.md']);
      assert.deepEqual(diff.removed, ['stale/old.txt']);
      assert.equal(diff.unchanged, 1);

      syncTree(src, dst, diff);
      assert.equal(readFileSync(join(dst, 'README.md'), 'utf-8'), 'new readme\n');
      assert.equal(readFileSync(join(dst, 'docs/new.md'), 'utf-8'), 'added\n');
      assert.equal(existsSync(join(dst, 'stale/old.txt')), false);
      assert.equal(existsSync(join(dst, 'stale')), false);
      // Preserves ignored dirs and target lockfile
      assert.equal(existsSync(join(dst, '.git/HEAD')), true);
      assert.equal(existsSync(join(dst, '.runtime/temp.log')), true);
      assert.equal(existsSync(join(dst, 'package-lock.json')), true);
      assert.deepEqual(listRelativeFiles(dst), [
        'docs/new.md',
        'package-lock.json',
        'README.md',
        'same.txt',
      ]);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  it('detects internal stack leaks in exported markdown docs', () => {
    const bundle = mkdtempSync(join(tmpdir(), 'gv-connect-leaks-'));
    try {
      writeFile(bundle, 'README.md', '# GV Connect\n\nInstalación independiente.\n');
      writeFile(bundle, 'INSTALL.md', 'Ver Command Center y workspace GV.\n');

      const leaks = checkExportLeaks(bundle);
      assert.equal(leaks.length, 2);
      assert.ok(leaks.some((l) => l.includes('Command Center')));
      assert.ok(leaks.some((l) => l.includes('workspace GV')));
    } finally {
      rmSync(bundle, { recursive: true, force: true });
    }
  });
});
