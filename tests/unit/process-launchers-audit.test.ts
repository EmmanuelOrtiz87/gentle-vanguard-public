#!/usr/bin/env node
/**
 * Unit Tests: audit de lanzadores de procesos (check-process-launchers).
 *
 * Clase 2026-12-22: el audit anterior no veía exec/execSync, descontaba un
 * bypass por archivo (`spawnOpts|base`) y una ventana de 10k caracteres podía
 * declarar oculto un spawn que no lo era. El scanner ahora enmascara
 * strings/comentarios y empareja la llamada real completa.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { findUnhiddenSpawnCalls } from '../../src/tools/check-process-launchers.js';

test('flaggea spawn/exec/execSync sin windowsHide (incluido execSync)', () => {
  const source = [
    "const a = spawn('node', ['x.ts']);",
    "const b = execSync('git status', { encoding: 'utf8' });",
    "const c = execFileSync('git', ['ls-files']);",
  ].join('\n');
  const hits = findUnhiddenSpawnCalls(source);
  assert.deepEqual(
    hits.map((h) => [h.line, h.api]),
    [
      [1, 'spawn'],
      [2, 'execSync'],
      [3, 'execFileSync'],
    ],
  );
  assert.ok(hits.every((h) => h.reason === 'missing-windowsHide'));
});

test('acepta windowsHide true inline, por variable y por spread', () => {
  const source = [
    "const a = spawn('node', ['x.ts'], { windowsHide: true });",
    "const spawnOpts = { stdio: 'ignore', windowsHide: true };",
    "const b = spawn('node', ['x.ts'], spawnOpts);",
    'const base = { detached: true, windowsHide: true };',
    'const c = spawn(cmd, { ...base, shell: true });',
    "const d = execFileSync('git', ['cat-file'], { ...spawnOpts, input: 'x' });",
  ].join('\n');
  assert.deepEqual(findUnhiddenSpawnCalls(source), []);
});

test('windowsHide false explícito se reporta con su razón', () => {
  const hits = findUnhiddenSpawnCalls("execSync('git status', { windowsHide: false });");
  assert.equal(hits.length, 1);
  assert.equal(hits[0].reason, 'explicit-windowsHide-false');
});

test('ignora métodos .exec(), declaraciones function y texto en strings/comentarios', () => {
  const source = [
    'const m = /x/.exec(input);',
    'const rows = db.exec(sql);',
    'function exec(cmd: string) { return cmd; }',
    "// spawn('node', ['hidden-in-comment']);",
    '/* execSync("git status"); */',
    'const code = "execSync(\'git status\')";',
    "const tpl = `spawn('node', ['x'])`;",
  ].join('\n');
  assert.deepEqual(findUnhiddenSpawnCalls(source), []);
});

test('argumentos largos (>10k) no evitan el hallazgo ni generan falso positivo', () => {
  const longArgs = Array.from({ length: 1200 }, (_, i) => `'arg-${i}'`).join(', ');
  const missing = `spawn('node', [${longArgs}]);`;
  assert.equal(findUnhiddenSpawnCalls(missing).length, 1);
  const hidden = `spawn('node', [${longArgs}], { windowsHide: true });`;
  assert.deepEqual(findUnhiddenSpawnCalls(hidden), []);
});
