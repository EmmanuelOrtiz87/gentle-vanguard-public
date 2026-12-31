import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gateBindings, type Gate } from '../../src/tools/gate-bindings.js';
import { executorBindings, contracts } from '../../src/tools/gate-executors.js';
import { evaluateGate } from '../../src/git/prepush-gate.js';

const read = (path: string) => readFileSync(path, 'utf8');
const gates: Gate[] = JSON.parse(read('config/quality-gates.json')).gates;
const enabled = gates.filter((g) => g.enforced);
const links = (rows: Gate[], reader?: typeof read) => [
  ...gateBindings('.', rows, reader),
  ...executorBindings('.', rows, reader),
];
const ids = (rows: Gate[]) => rows.map((g) => g.id).sort();

test('the two executor registries partition every enforced control exactly once', () => {
  const verified = links(gates);
  assert.equal(new Set(ids(gates)).size, gates.length);
  assert.deepEqual(verified.map(([id]) => id).sort(), ids(enabled));
  for (const [id, refs] of verified) {
    const gate = enabled.find((g) => g.id === id)!;
    assert.equal(refs.length, 1, id);
    assert.ok(gate.command?.trim(), id);
    assert.equal(gate.required, gate.failureAction === 'block', id);
  }
});

test('stale command, severity, enforcement or declaration cannot keep a binding', () => {
  for (const change of [
    (g: Gate) => ({ ...g, command: 'echo stale' }),
    (g: Gate) => ({ ...g, required: !g.required }),
    (g: Gate) => ({ ...g, failureAction: g.required ? 'warn' : 'block' }),
    (g: Gate) => ({ ...g, enforced: false }),
  ]) {
    const mutated = links(gates.map(change));
    assert.equal(mutated.length, enabled.length);
    assert.deepEqual(
      mutated.filter(([, refs]) => refs.length),
      [],
    );
  }
  const missing = links(gates, (path) =>
    path === 'config/declarations.json' ? '{"gates":[]}' : read(path),
  );
  assert.equal(missing.length, enabled.length);
  assert.deepEqual(
    missing.filter(([, refs]) => refs.length),
    [],
  );
});

test('each required composite failure blocks and cannot be silently made advisory', () => {
  const file = 'src/git/prepush-gate.ts';
  const source = read(file);
  const required = contracts
    .filter(([, where, , mode]) => where.startsWith('CHECKS ') && mode === 'block')
    .map(([id, where]) => [id, where.split(' ')[1]]);
  required.push(
    ['dashboard-ci-build', 'dashboard-build'],
    ['dashboard-ci-lint', 'dashboard-lint'],
    ['pre-push-owasp-agentic-2026', 'owasp-agentic'],
  );
  const anchor = "nonBlocking.add('stack-audit-apps')";
  assert.ok(source.includes(anchor));
  for (const [id, name] of required) {
    const mutated = source.replace(anchor, anchor + ";\nnonBlocking.add('" + name + "');");
    const stale = new Map(links(gates, (path) => (path === file ? mutated : read(path))));
    assert.deepEqual(stale.get(id), [], id);
    assert.equal(stale.get('pre-push-stack-audit-apps')?.length, 1);
    for (const status of ['fail', 'error'] as const) {
      const result = evaluateGate(
        [{ name, status, durationMs: 1, tail: '' }],
        new Set(['stack-audit-apps']),
      );
      assert.equal(result.allPass, false, id);
      assert.equal(result.allGreen, false, id);
      assert.equal(result.blockingFailures[0].name, name);
    }
  }
});
