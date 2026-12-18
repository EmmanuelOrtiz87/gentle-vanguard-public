import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkAccess } from '../../scripts/khorall/check-access.js';

function sample() {
  const row = (tool: string, data: object) => ({
    tool,
    channel: 'investigacion',
    trace: 'test',
    expected: data,
    observed: { ...data },
  });
  return {
    jira: row('jira_get_issue', {
      key: 'DEMO-1',
      title: 'Demo',
      status: 'Open',
      updated: '2026-12-17',
    }),
    confluence: row('confluence_get_page', { id: '123', title: 'Demo', version: 2 }),
    bitbucket: row('bb_get', { repo: 'demo/test', path: 'README.md', commit: 'a'.repeat(40) }),
  };
}

test('exige coincidencia de las tres lecturas con sus referencias', () => {
  const input = sample();
  assert.ok(checkAccess(input).every((r) => r.status === 'MATCH'));
  Object.assign(input.confluence.observed, { version: 3 });
  assert.equal(checkAccess(input)[1].status, 'MISMATCH');
});

test('no acepta chat libre, solo conexión o una traza ausente', () => {
  const input = sample();
  input.jira.channel = 'chat-libre';
  Object.assign(input.bitbucket, { observed: undefined });
  assert.deepEqual(
    checkAccess(input).map((r) => r.status),
    ['INCONCLUSIVE', 'MATCH', 'INCONCLUSIVE'],
  );
  input.jira.trace = '';
  assert.throws(() => checkAccess(input));
});

test('prioriza fallos de autenticación y evita imprimir material de las trazas', () => {
  const input = sample();
  Object.assign(input.jira, { error: '400 invalid_client test-marker' });
  Object.assign(input.confluence, { error: 'HTTP 403' });
  Object.assign(input.bitbucket, { error: '500 AUTH_MISSING' });
  const rows = checkAccess(input);
  assert.deepEqual(
    rows.map((r) => r.status),
    ['OAUTH_INVALID_CLIENT', 'FORBIDDEN', 'AUTH_MISSING'],
  );
  assert.doesNotMatch(JSON.stringify(rows), /test-marker/);
});

test('rechaza operaciones distintas y metadatos sin revisión de archivo', () => {
  const input = sample();
  input.jira.tool = 'jira_add_comment';
  assert.throws(() => checkAccess(input));
  assert.throws(() =>
    checkAccess({
      ...sample(),
      bitbucket: { ...input.bitbucket, observed: { repo: 'demo/test' } },
    }),
  );
});
