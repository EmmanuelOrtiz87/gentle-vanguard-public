import assert from 'node:assert/strict';
import test from 'node:test';
import { tmpdir } from 'node:os';
import { mkdtempSync, readFileSync, rmSync, copyFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { readJsonOrThrow } from '../../src/core/json-io.js';
import { runSync } from '../../src/core/run-command.js';
import { longChatReminder } from '../../src/session/session-reminders.js';
import { copilotHook, rewrite } from '../../src/integrations/minimax-chat-hook.js';
import {
  modelConversationEnv,
  modelSessionScope,
  modelStatePath,
  observeSelection,
  saveSelection,
  selectorReadbacks,
  selectorContinuity,
} from '../../src/ml/model-session-state.js';

const input = (session_id: string, command = 'npm run model:current') => ({
  hook_event_name: 'PreToolUse',
  session_id,
  tool_name: 'bash',
  tool_input: { command, timeout: 7 },
});

void test('lecturas pasivas separan ámbitos y valores sin copiar IDs, modelos ni actividad del puente', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'gv-selector-read-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const a = { CODEX_THREAD_ID: 'chat-privado-a' },
    b = { CODEX_THREAD_ID: 'chat-privado-b' };
  const first = modelStatePath(root, a),
    second = modelStatePath(root, b);
  const state = { provider: 'demo', model: 'modelo-privado' };
  const report = () => selectorReadbacks(root).find((r) => r.host === 'codex')!;
  saveSelection(first, state);
  saveSelection(second, state);
  observeSelection(first, state, b);
  observeSelection(first, state, { ...a, GV_MODEL_BRIDGE: '1' });
  assert.equal(report().matchingScopes, 0);
  observeSelection(first, state, a);
  const receipt = (file: string) => join(dirname(file), 'selector-read.json');
  const raw = readFileSync(receipt(first), 'utf8');
  assert.doesNotMatch(raw, /privado|demo/);
  copyFileSync(receipt(first), receipt(second));
  assert.equal(report().matchingScopes, 1);
  observeSelection(second, state, b);
  assert.deepEqual(report(), { host: 'codex', matchingScopes: 2, distinctSelections: 1 });
  longChatReminder(root, false, a);
  longChatReminder(root, false, a, Date.now() + 91 * 60_000);
  const readback = () => selectorContinuity(root).find((r) => r.host === 'codex')!;
  assert.equal(readback().remainingForTwo, 0);
  assert.deepEqual(readback().continuity, {
    started: 1,
    suggested: 1,
    maxPrompts: 0,
    reachedPromptLimit: 0,
    suggestedBeforeLimit: 1,
  });
  for (let turn = 1; turn < 20; turn++) assert.equal(longChatReminder(root, true, b), undefined);
  assert.equal(readback().continuity.maxPrompts, 19);
  assert.equal(readback().continuity.reachedPromptLimit, 0);
  assert.ok(longChatReminder(root, true, b));
  assert.deepEqual(readback().continuity, {
    started: 2,
    suggested: 2,
    maxPrompts: 20,
    reachedPromptLimit: 1,
    suggestedBeforeLimit: 1,
  });
  const changed = { ...state, model: 'otro' };
  saveSelection(second, changed);
  assert.equal(readback().remainingForTwo, 1);
  assert.equal(readback().continuity.maxPrompts, 0);
  assert.equal(report().matchingScopes, 1);
  observeSelection(second, changed, b);
  assert.equal(report().distinctSelections, 2);
  assert.equal(selectorReadbacks(root).length, 8);
});

void test('OpenCode Desktop, Qoder y Copilot conservan el ámbito de dos chats sin decidir permisos', async () => {
  const { default: plugin } = await import('../../.opencode/plugins/model-session.js');
  type Callback = Parameters<Parameters<typeof plugin.setup>[0]['tool']['hook']>[1];
  let before: Callback | undefined;
  await plugin.setup({
    tool: {
      async hook(name, handler) {
        assert.equal(name, 'execute.before');
        before = handler;
      },
    },
  });
  assert.ok(before);
  const paths = new Set<string>();
  for (const sessionID of ['privado-a', 'privado-b']) {
    const request = input(sessionID);
    const shell = { ...request.tool_input };
    before({ tool: 'shell', sessionID, input: shell });
    const qoder = rewrite({ ...request, tool_name: 'Bash' }, true, 'qoder')?.hookSpecificOutput;
    const copilot = copilotHook({
      sessionId: sessionID,
      toolName: 'powershell',
      toolArgs: JSON.stringify(request.tool_input),
    });
    assert.ok(qoder && copilot);
    assert.deepEqual(Object.keys(qoder), ['hookEventName', 'updatedInput']);
    assert.deepEqual(Object.keys(copilot), ['modifiedArgs']);
    for (const [host, command] of [
      ['opencode', shell.command],
      ['qoder', qoder.updatedInput.command],
      ['copilot', copilot.modifiedArgs.command],
    ] as const) {
      assert.ok(!command.includes(sessionID));
      const variable = 'GV_' + host.toUpperCase() + '_CHAT_KEY';
      const key = command.match(new RegExp(variable + "='?([0-9a-f]{64})"))?.[1];
      assert.ok(key);
      const env = { GV_ACTIVE_TOOL: host, [variable]: key, CODEX_THREAD_ID: 'outer' };
      const file = modelStatePath(tmpdir(), env);
      assert.equal(file, modelStatePath(tmpdir(), modelConversationEnv(host, sessionID)));
      paths.add(file);
      assert.equal(modelSessionScope({ ...env, ...modelConversationEnv(host, 'next') }).id, 'next');
    }
  }
  assert.equal(paths.size, 6);
  const untouched = { command: 'git status' };
  before({ tool: 'shell', sessionID: 'a', input: untouched });
  assert.equal(untouched.command, 'git status');
  assert.equal(copilotHook({ sessionId: 'a', toolName: 'bash', toolArgs: untouched }), undefined);
});

void test('el comando registrado por MiniMax conserva permisos, datos y ámbito del puente', () => {
  const config = readJsonOrThrow<{
    hooks: { PreToolUse: { matcher: string; hooks: { command: string }[] }[] };
  }>('.minimax/hooks.json');
  const [group] = config.hooks.PreToolUse;
  assert.equal(group.matcher, 'bash');
  const [node, script] = group.hooks[0].command.split(' ');
  assert.equal(node, 'node');
  assert.equal(script, 'src/integrations/minimax-chat-hook.ts');
  const paths = new Set<string>();
  for (const session of ['chat-a', 'chat-b']) {
    const result = runSync(process.execPath, [script], {
      input: JSON.stringify(input(session)),
      timeout: 5000,
    });
    assert.equal(result.status, 0, result.stderr);
    assert.ok(!result.stdout.includes(session));
    const decision = JSON.parse(result.stdout).hookSpecificOutput;
    assert.deepEqual(Object.keys(decision), ['hookEventName', 'updatedInput']);
    assert.equal(decision.updatedInput.timeout, 7);
    const match = decision.updatedInput.command.match(
      /GV_MINIMAX_CHAT_KEY='?([a-f0-9]{64})'?; npm run model:current\n/,
    );
    assert.ok(match);
    const env = {
      GV_ACTIVE_TOOL: 'minimax',
      GV_MINIMAX_CHAT_KEY: match[1],
      CODEX_THREAD_ID: 'outer',
    };
    const path = modelStatePath(tmpdir(), env);
    assert.equal(path, modelStatePath(tmpdir(), modelConversationEnv('minimax', session)));
    paths.add(path);
    assert.equal(
      modelSessionScope({ ...env, ...modelConversationEnv('minimax', 'next') }).id,
      'next',
    );
  }
  assert.equal(paths.size, 2);
});

void test('MiniMax restaura el entorno entre chats en una misma terminal', () => {
  const windows = process.platform === 'win32';
  const commands = ['a', 'b'].map((id) => {
    const result = rewrite(input(id), windows);
    assert.ok(result);
    return result.hookSpecificOutput.updatedInput.command;
  });
  const setup = windows
    ? "function npm { Write-Output $env:GV_MINIMAX_CHAT_KEY }; $env:GV_ACTIVE_TOOL='outer'; $env:GV_MINIMAX_CHAT_KEY='before'"
    : 'npm() { echo "$GV_MINIMAX_CHAT_KEY"; }; export GV_ACTIVE_TOOL=outer GV_MINIMAX_CHAT_KEY=before';
  const check = windows
    ? 'Write-Output "$env:GV_ACTIVE_TOOL $env:GV_MINIMAX_CHAT_KEY"'
    : 'echo "$GV_ACTIVE_TOOL $GV_MINIMAX_CHAT_KEY"';
  const script = [setup, commands[0], check, commands[1], check].join('\n');
  const result = windows
    ? runSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
        timeout: 10000,
      })
    : runSync('bash', ['-c', script], { timeout: 10000 });
  assert.equal(result.status, 0, result.stderr);
  const [a, afterA, b, afterB] = result.stdout.trim().split(/\r?\n/);
  assert.match(a, /^[a-f0-9]{64}$/);
  assert.match(b, /^[a-f0-9]{64}$/);
  assert.notEqual(a, b);
  assert.equal(afterA, 'outer before');
  assert.equal(afterB, 'outer before');
});

void test('MiniMax ignora otros comandos, rechaza claves inválidas y conserva la selección explícita', () => {
  for (const cmd of [
    'git status',
    'echo npm run model:current',
    'npm run model:current-extra/test',
    'npm run build',
  ]) {
    assert.equal(rewrite(input('x', cmd)), undefined);
  }
  assert.equal(rewrite({ ...input('x'), tool_name: 'read' }), undefined);
  assert.equal(rewrite(input(' ')), undefined);
  assert.ok(rewrite(input('x', 'npm run session:autostart:detached -- --session-reminders'), true));
  assert.ok(
    rewrite(input('x', 'node --import tsx src/ml/model-fallback-runtime.ts --get-current'), false),
  );
  const parent = {
    GV_ACTIVE_TOOL: 'minimax',
    GV_MINIMAX_CHAT_KEY: '../bad',
    GV_MODEL_RUN_ID: 'child',
  };
  assert.deepEqual(modelSessionScope(parent), { kind: 'process', id: 'child' });
  assert.equal(
    modelSessionScope({
      ...parent,
      GV_MINIMAX_CHAT_KEY: 'a'.repeat(64),
      GV_MODEL_SESSION_ID: 'owner',
    }).id,
    'owner',
  );
});

void test('las señales de escritorio y del puente resuelven la misma ruta por cliente', () => {
  for (const [host, signal] of [
    ['copilot', 'COPILOT_AGENT_SESSION_ID'],
    ['codex', 'CODEX_THREAD_ID'],
    ['kimi', 'KIMI_CODE_SESSION_ID'],
    ['qoder', 'QODER_SESSION_ID'],
    ['antigravity', 'ANTIGRAVITY_CONVERSATION_ID'],
    ['zcode', 'ZCODE_SESSION_ID'],
    ['opencode', 'OPENCODE_SESSION_ID'],
  ] as const) {
    const key = (id: string) => modelStatePath(tmpdir(), { [signal]: id });
    assert.equal(key('a'), modelStatePath(tmpdir(), modelConversationEnv(host, 'a')));
    assert.notEqual(key('a'), key('b'));
  }
});
