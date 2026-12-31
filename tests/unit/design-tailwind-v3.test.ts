import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSync } from '../../src/core/run-command.js';

test('Tailwind 3 adapter resolves through the package export in an isolated ESM consumer', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'gv-tailwind-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const source = resolve('packages/gv-design-system');
  const pkg = join(root, 'node_modules', '@gentle-vanguard', 'design-system');
  const dir = join(pkg, 'dist', 'adapters');
  mkdirSync(dir, { recursive: true });
  copyFileSync(join(source, 'package.json'), join(pkg, 'package.json'));
  for (const file of ['tailwind.v3.js', 'tailwind.v3.d.ts']) {
    copyFileSync(join(source, 'dist', 'adapters', file), join(dir, file));
  }
  const result = runSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
 import assert from 'node:assert/strict';
 import config,{gvDesignSystem,gvColors,gvRadius,gvSpacing,gvShadow,gvFontFamily} from '@gentle-vanguard/design-system/adapters/tailwind.v3';
 assert.equal(config,gvDesignSystem);
 const {extend}=config.theme;
 for(const [key,value] of Object.entries({colors:gvColors,borderRadius:gvRadius,spacing:gvSpacing,boxShadow:gvShadow,fontFamily:gvFontFamily}))assert.equal(extend[key],value);
 assert.equal(gvColors['gv-surface'],'var(--gv-surface)');
 assert.equal(gvRadius['gv-md'],'var(--gv-radius-md)');
 assert.equal(gvSpacing['gv-2'],'var(--gv-space-2)');
 `,
    ],
    { cwd: root, timeout: 10000 },
  );
  assert.equal(result.status, 0, result.stderr);
});
