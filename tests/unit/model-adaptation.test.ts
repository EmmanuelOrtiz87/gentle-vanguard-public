import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import Database from 'better-sqlite3';
import { automaticBudget, learnBudget } from '../../src/ml/model-adaptation.js';
import { recommendTask, resolveTargetModel } from '../../src/ml/model-enforcer.js';

const scope = { kind: 'opencode', id: 'current' };
const model = 'opencode-zen-C/nemotron-3.5-lightning-free';
const backup = 'opencode-zen-C/big-pickle';
const row = (chat: string, input = 100, error: string | null = null) => ({
  chat,
  input,
  output: 10,
  error,
  model,
});

test('uses the latest context after compaction, reserves growth and avoids double counting', () => {
  const history = [500, 380, 260, 140, 20, 180000].map((n) => row(scope.id, n));
  const budget = learnBudget([row('foreign', 999999), ...history], scope, 100, 30);
  assert.equal(budget.inputTokens, 620);
  assert.equal(budget.outputTokens, 8192);
  assert.equal(learnBudget(history, scope, 100, 200).inputTokens, 710);
  assert.equal(learnBudget([], scope, 100, 20).inputTokens, 120);
  assert.equal(learnBudget([], scope, 0, 0).outputTokens, 0);
  assert.equal(learnBudget([{ ...row(scope.id), output: 9000 }], scope, 1, 0).outputTokens, 9000);
});

test('distinct sessions break ties only after repeated failures and recover automatically', () => {
  const failed = [row('1', 0, 'APIError'), row('2', 0, 'APIError')];
  const rows = [
    ...failed,
    ...failed,
    row('3'),
    row('4'),
    row('5'),
    row('6', 0, 'MessageAbortedError'),
  ];
  const registry = JSON.parse(readFileSync('config/model-health-registry.json', 'utf8'));
  const choose = (samples: typeof rows, disqualified: string[] = []) =>
    resolveTargetModel(
      { healthy: [model, backup], qualified: [], unhealthy: [], disqualified },
      { model, provider: 'opencode-zen-C' },
      registry,
      { host: 'opencode', reliability: learnBudget(samples, scope, 0, 0).reliability },
    ).target?.model;
  assert.deepEqual(learnBudget(rows, scope, 0, 0).reliability, [
    { model, sessions: 5, failures: 2, penalty: 0.4 },
  ]);
  assert.equal(choose(rows.slice(0, 6)), model);
  assert.equal(choose(rows), backup);
  assert.equal(choose(rows, [backup]), model);
  assert.equal(choose([row('1'), ...rows]), model);
});

test('cold start uses the oldest available turn per workspace chat only with five samples', () => {
  const rows = [1, 2, 3, 4, 5].flatMap((n) => [row(String(n), 90000), row(String(n), n * 100)]);
  assert.equal(learnBudget(rows.slice(2), scope, 50, 0).inputTokens, 50);
  assert.equal(learnBudget(rows, scope, 50, 0).inputTokens, 500);
  assert.equal(learnBudget([row(scope.id), ...rows], scope, 50, 0).inputTokens, 110);
  assert.equal(learnBudget(rows, { kind: 'codex', id: 'other' }, 50, 0).inputTokens, 50);
});

test('real SQLite readback isolates chat, tenant, time and source without writing prompts', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'gv-adaptation-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = join(root, 'usage.db');
  const db = new Database(file);
  t.after(() => {
    if (db.open) db.close();
  });
  db.exec(`CREATE TABLE token_transactions(tenant_id,session_id,message_id,model,input_tokens,output_tokens,created_at);
 CREATE TABLE session(id,directory);
 CREATE TABLE message(id,session_id,data,time_created);`);
  const tenant = process.env.GENTLE_TENANT_ID || 'gentle-vanguard';
  const add = db.prepare(
    "INSERT INTO token_transactions VALUES(?,?,?,'codex',1000,50,datetime('now','localtime',?))",
  );
  add.run(tenant, 'current', 'codex:1', '-1 hour');
  add.run(tenant, 'current', 'codex:2', '+1 hour');
  add.run(tenant, 'current', 'codex:3', '-31 days');
  add.run(tenant, 'other', 'codex:4', '-1 hour');
  add.run(tenant, 'current', 'other:1', '-1 hour');
  add.run(tenant + 'x', 'current', 'codex:5', '-1 hour');
  const codex = automaticBudget(root, '', { kind: 'codex', id: 'current' }, file);
  assert.equal(codex.turns, 1);
  assert.equal(codex.inputTokens, 1050);
  db.prepare('INSERT INTO session VALUES(?,?)').run('current', root);
  db.prepare('INSERT INTO session VALUES(?,?)').run('other', root + 'x');
  const read = () =>
    automaticBudget(
      root,
      '',
      {
        ...scope,
        prehashed: true,
        id: createHash('sha256').update('opencode:current').digest('hex'),
      },
      file,
    );
  const insert = (id: number, chat: string, input: number) =>
    db.prepare('INSERT INTO message VALUES(?,?,?,?)').run(
      id,
      chat,
      JSON.stringify({
        role: 'assistant',
        providerID: 'p',
        modelID: 'm',
        tokens: { input, cache: { read: 500, write: 30 }, output: 20 },
      }),
      Date.now() - 10000 + id,
    );
  insert(1, 'current', 100);
  assert.equal(read().inputTokens, 650);
  insert(2, 'current', 200);
  insert(3, 'other', 90000);
  assert.equal(read().inputTokens, 750);
  assert.equal(read().reliability[0].sessions, 1);
  db.close();
  writeFileSync(join(root, 'invalid'), 'invalid');
  assert.equal(automaticBudget(root, 'test', scope, join(root, 'invalid')).degraded, true);
});

test('task advice reports counts without echoing task content', () => {
  const result = recommendTask('private-task'.repeat(400));
  assert.equal(result.estimate.prompt, 1200);
  assert.ok(result.needs.inputTokens! >= 1200);
  assert.ok(!JSON.stringify(result).includes('private-task'));
});
