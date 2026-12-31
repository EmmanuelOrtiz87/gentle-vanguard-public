import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { antigravityDeclarations } from '../../src/integrations/passive-client-evidence.js';

test('Antigravity limita la lectura a parámetros declarados sin inferir valores ausentes', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'gv-declared-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const config = join(dir, 'config.json');
  assert.equal(antigravityDeclarations(config).maxTokens, null);
  writeFileSync(
    config,
    JSON.stringify({
      aiSettings: {
        temperature: 0,
        maxTokens: 8192,
        localFirst: false,
        planFirstForComplex: 'false',
        extra: 'privado',
      },
    }),
  );
  assert.deepEqual(antigravityDeclarations(config), {
    temperature: 0,
    maxTokens: 8192,
    localFirst: false,
    planFirstForComplex: null,
  });
});
