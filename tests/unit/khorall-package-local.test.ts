import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { selectPackageFiles } from '../../scripts/khorall/package-local.js';

test('el paquete incluye solo rutas de la revisión y conserva las exclusiones locales', (t) => {
  const base = mkdtempSync(join(tmpdir(), 'khorall-package-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  for (const dir of ['reviews/before', 'generated', 'node_modules']) {
    mkdirSync(join(base, 'docs', dir), { recursive: true });
  }
  const files = ['docs/reviews/guía final.md', 'docs/index.md'];
  const tracked = [...files, 'docs/.gitignore', 'docs/generated/output', 'docs/node_modules/file'];
  for (const path of [...tracked, 'docs/reviews/before/local.json', 'docs/draft.md']) {
    writeFileSync(join(base, path), 'fixture');
  }
  const tree = tracked.join('\0') + '\0';
  assert.deepEqual(selectPackageFiles(['docs', files[1]], tree, base), [...files].sort());
  assert.throws(
    () => selectPackageFiles(['docs/draft.md'], tree, base),
    /Unversioned required input/,
  );
  assert.throws(
    () => selectPackageFiles(['docs/missing.md'], tree, base),
    /Missing required input/,
  );
});
