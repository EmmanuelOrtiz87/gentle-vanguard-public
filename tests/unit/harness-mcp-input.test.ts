import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { prepareHarnessInput } from '../../src/core/harness-mcp-input.js';
import { GV_SURFACE, readSurfaceTree } from '../../src/core/harness-surface.js';

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'gv-harness-'));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
  for (const path of ['a', 'b/rules']) mkdirSync(join(root, path), { recursive: true });
  writeFileSync(join(root, 'a', 'AGENTS.md'), 'A');
  writeFileSync(join(root, 'b', 'rules', 'DEMO.md'), 'B');
  writeFileSync(join(root, 'checks.json'), JSON.stringify({ base: { mustContain: ['ok'] } }));
  return root;
}
const valid = { domain: 'demo', k: 1, proposal_a: 'a', proposal_b: 'b' };
test('la lectura MCP rechaza enlaces en superficie de base y snapshots', (t) => {
  const root = fixture(t);
  linkSync(join(root, 'a', 'AGENTS.md'), join(root, 'AGENTS.md'));
  assert.throws(() => readSurfaceTree(GV_SURFACE, root, { rejectLinks: true }));
  mkdirSync(join(root, '.runtime'));
  symlinkSync(join(root, 'b'), join(root, '.runtime', 'harness-experience'), 'junction');
  assert.throws(() => prepareHarnessInput(root, { domain: 'demo', propose_auto: true }));
});
test('se aceptan pares explícitos o generación local automática sin crear resultados', (t) => {
  const root = fixture(t);
  const result = prepareHarnessInput(root, { ...valid, judge_file: 'checks.json' });
  assert.deepEqual(result.judge?.base?.mustContain, ['ok']);
  assert.equal(result.edits?.[0]['AGENTS.md'], 'A');
  assert.equal(result.edits?.[1]['rules/DEMO.md'], 'B');
  assert.equal(prepareHarnessInput(root, { domain: 'demo', propose_auto: true }).edits, undefined);
  assert.equal(existsSync(join(root, '.runtime')), false);
});
test('ningún modo ambiguo, dominio inválido, exceso de presupuesto o cuota sin autorizar', (t) => {
  const root = fixture(t);
  assert.throws(() => prepareHarnessInput(root, { domain: 'demo' }));
  for (const wrong of [
    { proposal_a: undefined },
    { proposal_a: '.' },
    { proposal_b: root },
    { proposal_b: '../x' },
    { proposal_b: 'a' },
    { propose_auto: true },
    { domain: 'bad/name' },
    { k: 1.5 },
    { k: 0 },
    { k: 1000000 },
    { substrate: 'codex' as const },
  ]) {
    assert.throws(() => prepareHarnessInput(root, { ...valid, ...wrong }, false));
  }
  assert.equal(existsSync(join(root, '.runtime')), false);
});
test('se rechazan jueces inválidos y ficheros ajenos a la superficie', (t) => {
  const root = fixture(t);
  for (const data of ['{', '{}', '{"base":{"mustContain":[1]}}', '{"bad":true}']) {
    writeFileSync(join(root, 'checks.json'), data);
    assert.throws(() => prepareHarnessInput(root, { ...valid, judge_file: 'checks.json' }));
  }
  writeFileSync(join(root, 'a', 'notes.txt'), 'unrelated');
  assert.throws(() => prepareHarnessInput(root, valid));
});
test('no se atraviesan enlaces en propuestas, juez ni directorio de salida', (t) => {
  const root = fixture(t);
  symlinkSync(join(root, 'a'), join(root, 'linked'), 'junction');
  assert.throws(() => prepareHarnessInput(root, { ...valid, proposal_a: 'linked' }));
  linkSync(join(root, 'checks.json'), join(root, 'linked.json'));
  assert.throws(() => prepareHarnessInput(root, { ...valid, judge_file: 'linked.json' }));
  symlinkSync(join(root, 'a'), join(root, 'b', 'linked'), 'junction');
  assert.throws(() => prepareHarnessInput(root, valid));
  symlinkSync(join(root, 'a'), join(root, '.runtime'), 'junction');
  assert.throws(() => prepareHarnessInput(root, { domain: 'demo', propose_auto: true }));
});
