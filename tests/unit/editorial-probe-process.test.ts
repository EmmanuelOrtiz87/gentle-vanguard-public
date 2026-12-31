import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { readJsonOrThrow } from '../../src/core/json-io.js';
import { runNpxTsxSync } from '../../src/core/run-command.js';
import { LOCAL_EDITORIAL_MODEL } from '../../src/agents/editorial-local.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { probeProcessFailed } from '../../src/agents/editorial-probe-process.js';

const completed = {
  status: 0,
  signal: null,
  stdout: JSON.stringify({ recommended: 'editorial-agent', delegation: { success: true } }),
};
test('la sonda acepta la terminación normal antes de validar el contenido', () => {
  assert.equal(probeProcessFailed(completed), false);
});
test('el JSON de éxito no compensa una salida fallida, una señal o un error de arranque', () => {
  for (const failure of [
    { status: 1 },
    { status: null },
    { signal: 'SIGTERM' as const },
    { error: new Error('spawn failed') },
  ])
    assert.equal(probeProcessFailed({ ...completed, ...failure }), true);
});

test('la sonda real rechaza un recibo válido si el hijo termina con código 7', (t) => {
  const root = resolve('.tmp');
  mkdirSync(root, { recursive: true });
  const cwd = mkdtempSync(join(root, 'probe-exit-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true, maxRetries: 4 }));
  const folder = join(cwd, 'src', 'orchestration');
  mkdirSync(folder, { recursive: true });
  const receipt = {
    recommended: 'editorial-agent',
    delegation: {
      success: true,
      editorial: {
        model: LOCAL_EDITORIAL_MODEL,
        consolidated: { verdict: 'pass' },
        output: { status: 'draft', text: 'Factura 123 del 2026-11-19 por 12,5 EUR [[123456]]' },
      },
    },
  };
  const script = resolve('src/agents/editorial-operability.ts');
  for (const code of [0, 7]) {
    writeFileSync(
      join(folder, 'route-and-delegate.ts'),
      'console.log(' + JSON.stringify(JSON.stringify(receipt)) + ');process.exitCode=' + code + ';',
    );
    const result = runNpxTsxSync(script, ['--verify-local'], { cwd, timeout: 30000 });
    assert.equal(result.status, code === 0 ? 0 : 1, result.stderr);
    const row = readJsonOrThrow<{ state: string; exitCode?: number }>(
      join(cwd, '.runtime/agent-probe/editorial.local.last.json'),
    );
    assert.equal(row.state, code === 0 ? 'operable' : 'broken');
    assert.equal(row.exitCode, code || undefined);
  }
});
