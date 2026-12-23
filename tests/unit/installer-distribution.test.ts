import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildPlan } from '../../src/infrastructure/installer-bootstrap.js';
import { removeDependencies } from '../../src/installer/remove-dependencies.js';

test('distribution uses strict doctor and Nexus without private health checks', () => {
  const plan = buildPlan('C:/example folder', false, true);
  assert.deepEqual(
    plan.phases.map((phase) => phase.id),
    ['doctor', 'nexus-init', 'nexus-check'],
  );
  assert.match(plan.phases[0].command, /--strict/);
  assert.throws(() => buildPlan('C:/example', true, true));
});

test('uninstall rejects unrelated roots and removes a deep pnpm tree without following junctions', (t) => {
  const work = mkdtempSync(join(tmpdir(), 'gv-clean-'));
  t.after(() => rmSync(work, { recursive: true, force: true }));
  const target = join(work, 'test installation');
  const modules = join(target, 'node_modules');
  const outside = join(work, 'external');
  mkdirSync(outside);
  writeFileSync(join(outside, 'keep'), 'ok');
  mkdirSync(join(modules, '.pnpm', 'a'.repeat(140), 'b'.repeat(140)), { recursive: true });
  symlinkSync(outside, join(modules, 'linked'), 'junction');
  assert.throws(() => removeDependencies(target));
  assert.ok(existsSync(modules));
  writeFileSync(join(target, 'bootstrap.cmd'), '');
  writeFileSync(join(target, 'uninstall.exe'), '');
  mkdirSync(join(target, 'config'));
  writeFileSync(join(target, 'config', 'installer-manifest.json'), '{"product":"Gentle-Vanguard"}');
  removeDependencies(target);
  assert.equal(existsSync(modules), false);
  assert.ok(existsSync(join(outside, 'keep')));
  assert.ok(existsSync(join(target, 'bootstrap.cmd')));
  removeDependencies(target);
});
