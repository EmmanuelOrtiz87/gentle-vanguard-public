import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { compositeCommands } from '../../src/tools/gate-bindings.js';
import { dump, load } from 'js-yaml';
import { contracts, executorBindings } from '../../src/tools/gate-executors.js';

const read = (file: string) => readFileSync(file, 'utf8');
const gates = JSON.parse(read('config/quality-gates.json')).gates;
test('70 executor contracts belong to the current catalog and have distinct evidence', () => {
  const result = executorBindings('.', gates);
  assert.equal(result.size, 70);
  const current = new Set(gates.map((gate: { id: string }) => gate.id));
  for (const [id, refs] of result) {
    assert.ok(current.has(id), id);
    assert.equal(refs.length, 1, id);
  }
});
for (const [id, where] of contracts)
  test('withdrawing ' + where + ' invalidates ' + id, () => {
    const [kind, key] = where.split(' ');
    let file = '.lefthook.yml',
      body: string;
    if (kind === 'CHECKS') {
      file = 'src/git/prepush-gate.ts';
      body = read(file).replace("name: '" + key + "'", "name: 'removed'");
    } else if (kind === 'session') {
      file = 'config/session-autostart.config.json';
      const config = JSON.parse(read(file));
      config.pipeline.steps.find((s: { id: string }) => s.id === key).enabled = false;
      body = JSON.stringify(config);
    } else if (kind === 'CI') {
      file = '.github/workflows/ci.yml';
      const [job, sub] = key.split('/');
      if (sub)
        file = (load(read(file)) as { jobs: Record<string, { uses: string }> }).jobs[
          job
        ].uses.replace(/^\.\//, '');
      const wf = load(read(file)) as { jobs: Record<string, unknown> };
      delete wf.jobs[sub || job];
      body = dump(wf);
    } else {
      const hooks = load(read(file)) as Record<string, { commands: Record<string, unknown> }>;
      delete hooks[kind].commands[key];
      body = dump(hooks);
    }
    assert.notEqual(body, read(file));
    assert.deepEqual(
      executorBindings('.', gates, (p) => (p === file ? body : read(p))).get(id),
      [],
    );
  });
test('an npm script must resolve to the reviewed implementation', () => {
  const pkg = JSON.parse(read('package.json'));
  pkg.scripts['mcp:policy'] = 'echo ok';
  assert.deepEqual(
    executorBindings('.', gates, (p) => (p === 'package.json' ? JSON.stringify(pkg) : read(p))).get(
      'mcp-policy-drift',
    ),
    [],
  );
});

test('composite preserves argument boundaries and dynamic base', () => {
  const text = read('src/git/prepush-gate.ts')
    .replace("'run', 'dashboard:lint'", "'run dashboard:lint'")
    .replace('resolveSecretScanBase(),', "'resolveSecretScanBase()',");
  const result = compositeCommands(text);
  assert.ok(result.has('dashboard-build'));
  assert.ok(!result.has('dashboard-lint'));
  assert.ok(!result.has('secret-scan'));
});
