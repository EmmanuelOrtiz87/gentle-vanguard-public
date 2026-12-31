import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import test from 'node:test';
import { desktopWarnings } from '../../src/integrations/tool-interoperability-audit.js';

test('desktop warnings distinguish missing and empty executables from standard installations', (t) => {
  const base = mkdtempSync(join(tmpdir(), 'gv-desktop-check-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const env = { ProgramFiles: base, LOCALAPPDATA: base };
  assert.deepEqual(desktopWarnings(env, 'linux'), []);
  assert.equal(desktopWarnings(env, 'win32').length, 2);
  for (const tool of ['MiniMax Code', 'Antigravity']) {
    const dir = join(base, tool);
    mkdirSync(dir);
    writeFileSync(join(dir, tool + '.exe'), tool === 'Antigravity' ? '' : 'fixture');
  }
  const warnings = desktopWarnings(env, 'win32');
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /^Antigravity/);
  const local = join(base, 'Programs', 'Antigravity');
  mkdirSync(local, { recursive: true });
  writeFileSync(join(local, 'Antigravity.exe'), 'fixture');
  assert.deepEqual(desktopWarnings(env, 'win32'), []);
});
