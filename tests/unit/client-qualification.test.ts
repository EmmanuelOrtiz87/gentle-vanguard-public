import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assessBinding,
  assessChatProbe,
  readV2Delegation,
  assessModelProbe,
  surfaceQualification,
} from '../../src/integrations/client-qualification.js';

function nativeHistory(
  overrides: {
    parentID?: string;
    providerID?: string;
    pending?: boolean;
    modelOverride?: boolean;
    failRead?: boolean;
  } = {},
) {
  const calls: string[][] = [];
  const model = { providerID: 'opencode-zen-C', id: 'big-pickle' };
  const run = ((_: string, args: string[]) => {
    calls.push(args);
    const child = args.includes('sessionID=ses_child');
    const data =
      args[1] === 'session.get'
        ? child
          ? {
              id: 'ses_child',
              parentID: overrides.parentID ?? 'ses_parent',
              agent: 'explore',
              model: { ...model, providerID: overrides.providerID ?? model.providerID },
              time: { idle: 3000, busy: 1000 },
            }
          : { id: 'ses_parent', model }
        : child
          ? [
              {
                type: 'assistant',
                time: { completed: overrides.pending ? undefined : 2000 },
                content: [{ type: 'text', text: 'Final result' }],
              },
            ]
          : [
              {
                type: 'assistant',
                content: [
                  {
                    type: 'tool',
                    name: 'subagent',
                    state: {
                      status: 'completed',
                      input: {
                        agent: 'explore',
                        ...(overrides.modelOverride ? { model: 'other' } : {}),
                      },
                      metadata: { sessionID: 'ses_child', status: 'running' },
                    },
                  },
                ],
              },
            ];
    return {
      status: overrides.failRead ? 1 : 0,
      stdout: JSON.stringify({ data }),
      stderr: '',
      error: null,
      signal: null,
    };
  }) as Parameters<typeof readV2Delegation>[2];
  return { run, calls };
}

test('native v2 readback requires a completed child, inherited model and real parent; only reads history', () => {
  const { run, calls } = nativeHistory();
  const result = readV2Delegation('desktop.exe', 'ses_parent', run);
  assert.equal(result.qualified, true);
  assert.deepEqual(
    result.children?.map((child) => child.agent),
    ['explore'],
  );
  assert.equal(result.children?.[0].completedAt, '1970-01-01T00:00:02.000Z');
  assert.ok(
    calls.every(
      (args) => args[0] === 'api' && ['session.get', 'session.message.list'].includes(args[1]),
    ),
  );
});

test('dispatch completed means launched, not child completed; mismatches and failed reads never qualify', () => {
  for (const overrides of [
    { pending: true },
    { parentID: 'ses_other' },
    { providerID: 'other' },
    { modelOverride: true },
    { failRead: true },
  ]) {
    const { run } = nativeHistory(overrides);
    assert.equal(
      readV2Delegation('desktop.exe', 'ses_parent', run).qualified,
      false,
      JSON.stringify(overrides),
    );
  }
  const { run, calls } = nativeHistory();
  assert.throws(() => readV2Delegation('desktop.exe', '--invalid', run), /actual OpenCode/);
  assert.equal(calls.length, 0);
});

test('chat requires exact final answer and completion, and never certifies tool execution', () => {
  const text = JSON.stringify({ type: 'text', part: { text: 'GV_CHAT_OK' } });
  const finish = JSON.stringify({ type: 'step_finish', part: { reason: 'stop' } });
  const output = `${text}\n${finish}`;
  assert.equal(assessChatProbe(0, output).qualified, true);
  for (const invalid of [
    text,
    '{}',
    'invalid',
    output.replace('GV_CHAT_OK', 'wrong'),
    `${output}\n${JSON.stringify({ type: 'tool_use' })}`,
    `${output}\n${JSON.stringify({ type: 'error' })}`,
  ]) {
    assert.equal(assessChatProbe(0, invalid).qualified, false);
  }
  assert.equal(assessChatProbe(1, output).qualified, false);
});

test('model qualification records a subprocess timeout distinctly', () => {
  const result = assessModelProbe(null, '', '', 'ETIMEDOUT');
  assert.equal(result.qualified, false);
  assert.equal(result.reason, 'OpenCode fixture timed out');
});

test('v2 structured free-limit keeps HTTP 429 distinct from legacy HTTP 403', () => {
  const result = assessModelProbe(
    1,
    JSON.stringify({ type: 'error', error: { type: 'provider.free-limit', status: 429 } }),
    '',
  );
  assert.equal(result.qualified, false);
  assert.equal(result.reason, 'Selected session request denied (free usage limit; HTTP 429)');
});

test('an observed provider refusal remains visible when the CLI subsequently times out', () => {
  const stderr =
    'level=ERROR message="stream error" error.error="AI_APICallError: Free usage limit reached"';
  const result = assessModelProbe(null, '', stderr, 'ETIMEDOUT');
  assert.equal(result.qualified, false);
  assert.equal(result.reason, 'Provider denied request (free usage limit / HTTP 403)');
  assert.equal(assessModelProbe(1, '{"statusCode":403}', '').reason, result.reason);
  assert.equal(assessModelProbe(0, '', 'FreeTierError').qualified, false);
});

test('installation PASS does not certify runtime task execution', () => {
  assert.equal(surfaceQualification('PASS').level, 'declared');
  assert.equal(surfaceQualification('PASS').qualified, false);
});
test('binding requires a successful resolver returning the exact host identity', () => {
  const receipt = JSON.stringify({ session_id: 'host-returned' });
  assert.equal(assessBinding(0, receipt, 'host-returned'), true);
  for (const invalid of [
    '{}',
    'null',
    '{',
    '{"session_id":123}',
    '{"session_id":"host-returned "}',
  ]) {
    assert.equal(assessBinding(0, invalid, 'host-returned'), false);
  }
  for (const status of [1, null])
    assert.equal(assessBinding(status, receipt, 'host-returned'), false);
  for (const id of [undefined, '', '  ', 'foreign'])
    assert.equal(assessBinding(0, receipt, id), false);
  assert.equal(assessBinding(0, '{"session_id":" "}', ' '), false);
});
test('model error, fallback, or a marker without accepted output never qualifies SDD', () => {
  const answer =
    'GV_SDD_PROBE {"requirements":["3 failed PINs"],"acceptance":["third failure locks","60 second boundary unlocks"],"unresolvedQuestions":["retry window?"]}';
  const stdout = [
    {
      type: 'tool_use',
      part: {
        tool: 'task',
        state: {
          status: 'completed',
          input: { subagent_type: 'sdd-explore' },
          output: `<task_result>${answer}</task_result>`,
        },
      },
    },
    { type: 'step_finish', part: { reason: 'stop' } },
  ]
    .map((event) => JSON.stringify(event))
    .join('\n');
  assert.equal(assessModelProbe(0, stdout, '').qualified, true);
  assert.equal(assessModelProbe(0, stdout, 'Falling back to default agent').qualified, false);
  assert.equal(assessModelProbe(1, '403 FreeTierError', '').qualified, false);
  assert.equal(assessModelProbe(0, 'GV_SDD_PROBE', '').qualified, false);
  assert.equal(
    assessModelProbe(0, JSON.stringify({ type: 'text', part: { text: answer } }), '').qualified,
    false,
  );
  assert.equal(
    assessModelProbe(0, stdout.replace('sdd-explore', 'other-agent'), '').qualified,
    false,
  );
  assert.equal(assessModelProbe(0, stdout.replace('completed', 'error'), '').qualified, false);
  assert.equal(assessModelProbe(0, stdout.split('\n')[0], '').qualified, false);
});
