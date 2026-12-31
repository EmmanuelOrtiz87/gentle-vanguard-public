import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, linkSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkCodegraph, healthyCodegraph } from '../../src/security/gateguard-mcp.js';

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'gv-guard-'));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
  return { root, state: join(root, '.gateguard-state.json') };
}
test('servidores ajenos y estado enlazado se rechazan antes del sondeo', async (t) => {
  const { root, state } = fixture(t);
  let calls = 0;
  const probe = () => {
    calls++;
    return 0;
  };
  for (const name of ['other', '', 'sub/server', 'CodeGraph']) {
    await assert.rejects(checkCodegraph(name, true, probe, root));
  }
  assert.equal(existsSync(state), false);
  const target = join(root, 'sample.json');
  writeFileSync(target, '{}');
  linkSync(target, state);
  await assert.rejects(checkCodegraph('codegraph', false, probe, root));
  assert.equal(readFileSync(target, 'utf8'), '{}');
  assert.equal(calls, 0);
});
test('el estado nulo, el reintento fallido y la recuperación conservan el contrato', async (t) => {
  const { root } = fixture(t);
  const statuses = [null, 1, 0];
  const probe = () => statuses.shift()!;
  const first = await checkCodegraph('codegraph', true, probe, root);
  assert.equal(first.Status, 'unhealthy');
  assert.match(first.LastFailure!.Reason, /1/);
  assert.equal(statuses.length, 1);
  assert.equal(healthyCodegraph(JSON.stringify(first)), false);
  const second = await checkCodegraph('codegraph', false, probe, root);
  assert.equal(second.LastFailure, null);
  assert.equal(healthyCodegraph(JSON.stringify(second)), true);
  for (const value of ['{}', 'bad', '{"Server":"other","Status":"healthy"}']) {
    assert.equal(healthyCodegraph(value), false);
  }
});
test('tras tres fallos se respeta el corte preexistente', async (t) => {
  const { root } = fixture(t);
  let count = 0;
  for (let i = 0; i < 4; i++) {
    const result = await checkCodegraph(
      'codegraph',
      false,
      () => {
        count++;
        throw new Error('fixture');
      },
      root,
    );
    assert.equal(result.Status, 'unhealthy');
  }
  assert.equal(count, 3);
});
