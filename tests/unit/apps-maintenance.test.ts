import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test, type TestContext } from 'node:test';
import { runNpxTsxSync } from '../../src/core/run-command.js';
import { maintenance, pausedUntil } from '../../src/ops/apps-maintenance.js';

function fixture(t: TestContext) {
  const work = resolve('.runtime');
  mkdirSync(work, { recursive: true });
  const root = mkdtempSync(join(work, 'maintenance-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
  return root;
}

test('pausa acotada, vencimiento exacto y reanudación idempotente', (t) => {
  const root = fixture(t);
  const now = Date.now();
  assert.equal(maintenance(root, []), undefined);
  assert.equal(maintenance(root, ['pause'], now), now + 3600000);
  for (const arg of ['0', '-1', '0.1', 'NaN', '1441']) {
    assert.throws(() => maintenance(root, ['pause', arg]), /Uso/);
  }
  assert.equal(pausedUntil(root, now + 3599999), now + 3600000);
  assert.equal(pausedUntil(root, now + 3600000), undefined);
  assert.equal(maintenance(root, ['pause', '2'], now), now + 120000);
  for (let i = 0; i < 2; i++) assert.equal(maintenance(root, ['resume']), undefined);
  assert.equal(pausedUntil(root), undefined);
});

test('arranques desatendidos en pausa y fallo visible al faltar el servidor tras reanudar', (t) => {
  const root = fixture(t);
  const ops = join(root, 'src', 'ops');
  mkdirSync(ops, { recursive: true });
  for (const name of ['apps-keepalive.ts', 'apps-maintenance.ts'])
    copyFileSync(join('src', 'ops', name), join(ops, name));
  writeFileSync(join(root, 'package.json'), '{"type":"module"}');
  const cli = (file: string, ...args: string[]) =>
    runNpxTsxSync(file, args, { cwd: root, timeout: 10000, env: { ...process.env, CC_PORT: '0' } });
  const launch = () => cli(resolve('apps/command-center/start.ts'), '--no-browser');
  const command = join(ops, 'apps-maintenance.ts');
  assert.equal(cli(command, 'pause', '3').status, 0);
  assert.match(cli(command, 'status').stdout, /en pausa/);
  assert.equal(cli(join(ops, 'apps-keepalive.ts')).status, 0);
  assert.match(
    readFileSync(join(root, '.runtime', 'apps-keepalive.log'), 'utf8'),
    /Mantenimiento activo/,
  );
  const paused = launch();
  assert.equal(paused.status, 0, paused.stderr);
  assert.match(paused.stdout, /Mantenimiento activo/);
  assert.equal(cli(command, 'resume').status, 0);
  const failed = launch();
  assert.equal(failed.status, 1, failed.stderr);
  assert.match(failed.stderr, /Sin respuesta/);
  assert.doesNotMatch(failed.stdout, /started/);
});
