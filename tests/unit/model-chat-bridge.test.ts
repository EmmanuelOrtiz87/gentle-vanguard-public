import assert from 'node:assert/strict';
import test from 'node:test';
import { ChatBindings } from '../../src/integrations/model-chat-bridge.js';
import { modelSessionScope } from '../../src/ml/model-session-state.js';

function terminal(bindings: ChatBindings, sessionId: string) {
  const params = {
    sessionId,
    command: 'unchanged',
    env: [
      { name: 'keep', value: 'yes' },
      { name: 'gv_model_session_id', value: 'parent' },
    ],
  };
  bindings.response({ id: 1, method: 'terminal/create', params });
  assert.equal(params.command, 'unchanged');
  assert.equal(params.env[0].value, 'yes');
  return Object.fromEntries(params.env.map(({ name, value }) => [name, value]));
}

for (const host of ['minimax', 'kimi', 'antigravity', 'copilot', 'qoder', 'opencode'] as const) {
  void test(host + ' vincula terminales ACP solo con la sesión confirmada', () => {
    const b = new ChatBindings(host);
    b.request({ id: 1, method: 'session/new' });
    b.request({ id: '1', method: 'session/new' });
    assert.equal(terminal(b, 'a').GV_ACTIVE_TOOL, undefined);
    b.response({ id: '1', result: { sessionId: 'b' } });
    b.response({ id: 1, result: { sessionId: 'a' } });
    for (const id of ['b', 'a']) {
      const env = terminal(b, id);
      assert.equal(env.gv_model_session_id, undefined);
      assert.equal(env.GV_MODEL_SESSION_ID, '');
      assert.deepEqual(modelSessionScope({ CODEX_THREAD_ID: 'outer', ...env }), { kind: host, id });
    }
    assert.equal(terminal(new ChatBindings(host), 'a').GV_ACTIVE_TOOL, undefined);
  });
}

void test('una respuesta fallida, repetida o sin solicitud no identifica un chat', async () => {
  const b = new ChatBindings('kimi');
  b.request({ id: 1, method: 'session/new' });
  b.response({ id: 1, error: { code: 401 } });
  b.response({ id: 1, result: { sessionId: 'a' } });
  b.response({ id: 2, result: { sessionId: 'b' } });
  b.request({ id: 3, method: 'session/load', params: { sessionId: 'c' } });
  b.response({ id: 3, result: { sessionId: 'd' } });
  for (const sessionId of ['a', 'b', 'c', 'd', '', undefined]) {
    await assert.rejects(b.selection('.', { sessionId }), /sin confirmar/);
  }
  b.request({ id: 4, method: 'session/resume', params: { sessionId: 'ok' } });
  b.response({ id: 4, result: {} });
  assert.equal(terminal(b, 'ok').KIMI_SESSION_ID, 'ok');
  await assert.rejects(b.selection('.', { sessionId: 'ok', model: '--watch-agent' }), /inválido/);
});

void test('las respuestas de app-server no se mezclan con ACP', async () => {
  for (const host of ['codex', 'zcode'] as const) {
    const b = new ChatBindings(host);
    b.request({ id: 1, method: host === 'codex' ? 'thread/start' : 'session/create' });
    b.response({ id: 1, result: { sessionId: 'wrong' } });
    await assert.rejects(b.selection('.', { sessionId: 'wrong' }), /sin confirmar/);
  }
});
