import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  localConfig,
  checkAnswer,
  checkCatalog,
  planLocal,
  requireHeadroom,
} from '../../src/tools/opencode-ollama.js';

const qwen = 'qwen2.5-coder:7b';
test('deny inference below the memory floor without blocking catalog reads', () => {
  const floor = 16 * 1024 ** 3;
  for (const available of [0, NaN, Infinity, floor - 1])
    assert.throws(() => requireHeadroom('check', available), /16 GiB/);
  requireHeadroom('check', floor);
  requireHeadroom('catalog', 0);
});
const lfm = 'lfm24:latest';
const ok = async () => new Response(JSON.stringify({ details: { parameter_size: '7B' } }));

test('isolated mode has no remote route, tools or automatic LFM selection', async () => {
  const checks: string[] = [];
  const cfg = await localConfig('catalog', async (url, init) => {
    assert.equal(String(url), 'http://127.0.0.1:11434/api/show');
    assert.equal(init?.redirect, 'error');
    checks.push(JSON.parse(String(init?.body)).model);
    return ok();
  });
  assert.deepEqual(checks, [qwen, lfm]);
  assert.deepEqual(cfg.enabled_providers, ['ollama']);
  assert.equal(cfg.provider.ollama.options.baseURL, 'http://127.0.0.1:11434/v1');
  assert.equal(cfg.model, 'ollama/' + qwen);
  assert.equal(cfg.small_model, cfg.model);
  assert.equal(cfg.permission, 'deny');
  assert.deepEqual(cfg.mcp, {});
  assert.deepEqual(Object.keys((await localConfig('check', ok)).provider.ollama.models), [qwen]);
});
test('reject cloud proxies, missing models and arbitrary modes', async () => {
  await assert.rejects(
    localConfig(
      'check',
      async () => new Response('{"remote_host":"external","details":{"parameter_size":"7B"}}'),
    ),
  );
  await assert.rejects(localConfig('catalog', async () => new Response(null, { status: 404 })));
  assert.throws(() => planLocal('run', '123456'));
  assert.throws(() => planLocal('check', 'user prompt'));
  assert.ok(!planLocal('catalog', '123456').includes('run'));
});
test('catalog must match the exact two allowed identifiers', () => {
  const rows = 'ollama/' + lfm + '\nollama/' + qwen;
  checkCatalog(rows);
  for (const bad of [
    '',
    rows.split('\n')[0],
    rows + '\nollama/unexpected',
    rows + '\nollama/' + lfm,
  ])
    assert.throws(() => checkCatalog(bad));
});
test('reject empty, partial, tool-using and mismatched answers', () => {
  const row = (type: string, part: object, sessionID = 'a') =>
    JSON.stringify({ type, part, sessionID });
  const answer = row('text', { text: '123456' });
  const done = row('step_finish', { reason: 'stop', tokens: { output: 3 } });
  const output = answer + '\n' + done;
  checkAnswer(output, '123456');
  for (const bad of [
    '',
    answer,
    done,
    output.replace('123456', '654321'),
    output.replace('"output":3', '"output":0'),
    output + '\n' + row('error', {}),
    output + '\n' + row('tool_use', {}),
    answer + '\n' + row('step_finish', { reason: 'stop', tokens: { output: 2 } }, 'b'),
  ])
    assert.throws(() => checkAnswer(bad, '123456'));
});
