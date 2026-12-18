import assert from 'node:assert/strict';
import { test } from 'node:test';
import { astraDesktopCli } from '../../src/agents/editorial-provider.js';
import { codexAdvice, nativeTaskAdvice } from '../../src/orchestration/recommend-agent.js';
import { editorialCodexOptions } from '../../src/orchestration/route-and-delegate.js';

const astra = 'gpt-6.3-astra';

test('native advice stays on the identified host and never executes a probe', () => {
  const a = { ANTIGRAVITY_SESSION_ID: 'a' };
  const b = { CODEX_THREAD_ID: 'b' };
  assert.equal(nativeTaskAdvice('security', 'fixture', a)?.mode, 'planning');
  assert.equal(nativeTaskAdvice('general', 'fixture', a)?.mode, 'direct');
  assert.equal(nativeTaskAdvice('security', 'fixture', b)?.effort, 'high');
  assert.equal(nativeTaskAdvice('security', 'fixture', { ...a, ...b }), undefined);
  assert.equal(
    nativeTaskAdvice('security', 'fixture', { ...a, GV_DELEGATION_PROBE: '1' }),
    undefined,
  );
  assert.equal(nativeTaskAdvice('security', 'e2e-agent', b), undefined);
});

test('only explicit Codex editorial work uses the project profile and respects overrides', () => {
  const rec = { domain: 'editorial', recommended: 'editorial-agent' };
  assert.deepEqual(editorialCodexOptions(false, rec, {}), {});
  assert.deepEqual(editorialCodexOptions(true, { ...rec, recommended: 'e2e-agent' }, {}), {});
  assert.deepEqual(editorialCodexOptions(true, { ...rec, domain: 'testing' }, {}), {});
  for (const key of ['ORCHESTRATOR_MODEL', 'AGENT_MODEL', 'FORCE_MODEL', 'SESSION_MODEL'])
    assert.deepEqual(editorialCodexOptions(true, rec, { [key]: 'explicit' }), {});
  assert.deepEqual(editorialCodexOptions(true, rec, {}), { model: astra, codexEffort: 'medium' });
  assert.deepEqual(editorialCodexOptions(true, rec, {}, true), {
    model: astra,
    codexEffort: 'high',
  });
  assert.deepEqual(editorialCodexOptions(true, rec, { GV_EDITORIAL_LOCAL_ONLY: '1' }, true), {});
  assert.deepEqual(
    editorialCodexOptions(true, rec, { ORCHESTRATOR_REASONING_EFFORT: 'medium' }, true),
    { model: astra, codexEffort: 'medium' },
  );
  assert.deepEqual(editorialCodexOptions(true, rec, { ORCHESTRATOR_REASONING_EFFORT: 'high' }), {
    model: astra,
    codexEffort: 'high',
  });
});
const root = 'C:\\Program Files';
const cli =
  root + '\\WindowsApps\\OpenAI.Codex_26.1212.4238.0_x64__2p2nqsd0c76g0\\app\\resources\\codex.exe';

test('only Astra uses the available packaged Desktop CLI', () => {
  assert.equal(
    astraDesktopCli(astra, cli, root, () => true),
    cli,
  );
  assert.equal(
    astraDesktopCli(astra, cli, root, () => false),
    undefined,
  );
  for (const other of ['gpt-5.6-luna', 'ollama/local', astra + '-other'])
    assert.equal(
      astraDesktopCli(other, cli, root, () => true),
      undefined,
    );
  for (const path of [
    '',
    'codex.exe',
    cli.replace(root, 'C:\\Temp'),
    cli.replace('2p2nqsd0c76g0', 'other'),
    cli.replace('codex.exe', 'other.exe'),
  ])
    assert.equal(
      astraDesktopCli(astra, path, root, () => true),
      undefined,
    );
});

test('host advice keeps routine tasks at medium and flags high risk without applying it', () => {
  for (const domain of ['testing', 'editorial', 'general']) {
    const advice = codexAdvice(domain, 'fixture', astra);
    assert.equal(advice.model, astra);
    assert.equal(advice.effort, 'medium');
    assert.equal(advice.applied, false);
  }
  for (const domain of ['security', 'architecture'])
    assert.equal(codexAdvice(domain, 'fixture', astra).effort, 'high');
  assert.equal(codexAdvice('code-review', 'fixture', astra, 'high').effort, 'high');
  assert.equal(codexAdvice('code-review', 'fixture', astra, 'standard').effort, 'medium');
});

test('local smoke and unsupported profiles receive no inference recommendation', () => {
  for (const advice of [
    codexAdvice('e2e', 'e2e-agent', astra),
    codexAdvice('testing', 'fixture', null),
    codexAdvice('security', 'fixture', 'other'),
  ]) {
    assert.equal(advice.model, null);
    assert.equal(advice.effort, null);
  }
});
