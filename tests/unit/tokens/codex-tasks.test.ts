import assert from 'node:assert/strict';
import test from 'node:test';
import { completedTasks, recoverySummary } from '../../../src/tokens/codex-tasks.js';
import { summarizeReinjection } from '../../../src/tokens/codex-reinjection.js';
import { recoveryHint } from '../../../src/compression/recovery-hook.js';
import { hasRecoveryPage } from '../../../src/tokens/codex-tool-costs.js';
import {
  contextSources,
  summarizeSources,
  sessionRecovery,
} from '../../../src/tokens/codex-context-sources.js';

const event = (type: string, payload: object, ms = 2000) =>
  JSON.stringify({ type, payload, timestamp: new Date(ms) });
const usage = (n: number) => ({
  input_tokens: 100 * n,
  cached_input_tokens: 80 * n,
  output_tokens: 10 * n,
  reasoning_output_tokens: 2 * n,
  total_tokens: 110 * n,
});

test('recovery requires marked source lines in text or JSON', () => {
  assert.ok(hasRecoveryPage([{ text: 'GV-read/1\r\n3:á' }]));
  assert.ok(hasRecoveryPage('{"lines":["2:example"],"next":null,"recovery":"GV-read/1"}'));
  for (const output of ['GV-read/1', '1:GV-read/1', '{"lines":[],"recovery":"GV-read/1"}'])
    assert.equal(hasRecoveryPage(output), false);
});

test('recovery separates delivered hints, marked pages and independent five-call costs', () => {
  const make = (
    session: string,
    mode: 'base' | 'page' | 'failed' | 'manual',
    count = 5,
    profile = 'test',
  ) => {
    const sources = contextSources();
    const text = '# AGENTS.md instructions for private\n<INSTRUCTIONS>current</INSTRUCTIONS>';
    sources.reset('compacted', [{ type: 'message', role: 'user', content: [{ text }] }], 'current');
    if (mode !== 'manual')
      sources.item({
        type: 'message',
        role: 'developer',
        content: [{ text: recoveryHint({ hook_event_name: 'SessionStart', source: 'compact' }) }],
      });
    sources.usage(usage(1));
    const input =
      mode === 'base'
        ? 'Get-Content src/demo.ts'
        : 'optimize:output --recover --file src/demo.ts --locate name';
    sources.item({ type: 'custom_tool_call', name: 'exec', input, call_id: 'a' });
    const output = mode === 'failed' || mode === 'base' ? '1:private' : 'GV-read/1\n1:private';
    sources.item({ type: 'custom_tool_call_output', output, call_id: 'a' });
    for (let i = 1; i < count; i++) sources.usage(usage(mode === 'base' ? 2 : 1));
    return { session, profile, sources, prompt: 'private', followups: 0, ambiguous: false };
  };
  const rows = [
    make('a', 'page'),
    make('a', 'page'),
    make('b', 'manual'),
    make('c', 'failed'),
    make('d', 'page', 4),
    make('e', 'base', 5, 'other'),
    make('a', 'base'),
  ];
  assert.deepEqual(summarizeReinjection(rows).recoveryReads.matchedRequests, []);
  const result = summarizeReinjection([...rows, make('f', 'base')]).recoveryReads;
  assert.deepEqual(result, {
    sessions: 6,
    sessionsWithHint: 5,
    eligibleBaselineSessions: 2,
    eligibleRecoveredSessions: 1,
    sessionsWithPage: 3,
    sessionsWithHintAndPage: 2,
    windowsWithPage: 4,
    matchedRequests: [
      {
        baselineSessions: 1,
        recoveredSessions: 1,
        baselineMeanFresh: 180,
        recoveredMeanFresh: 100,
        freshSaved: 80,
      },
    ],
  });
  assert.doesNotMatch(JSON.stringify(result), /private/);
});

test('compact recovery reports keep exclusions and distinguish missing observations from zero savings', () => {
  const report = completedTasks([], process.cwd(), 1000, 4000);
  const summary = recoverySummary(report);
  assert.equal(summary.paired, null);
  assert.equal(summary.freshPerCallP50.firstAfter, null);
  assert.deepEqual(summary.excluded, report.excluded);
  assert.ok(!('sameInitialRequest' in summary));
});

test('session comparison weights the first complete pair once and separates fresh from cached', () => {
  const delivery = (session: string, scale: number, excerpt = false) => {
    const sources = contextSources();
    for (let i = 0; i < 5; i++) sources.usage(usage(4));
    sources.reset('compacted');
    if (excerpt) {
      sources.item({
        type: 'custom_tool_call',
        call_id: 'a',
        name: 'exec',
        input: 'optimize:output --locate private --show --around 2 --source-bytes 2048',
      });
      sources.item({ type: 'custom_tool_call_output', call_id: 'a', output: '1:á' });
    }
    for (let i = 0; i < 5; i++) sources.usage({ ...usage(scale), cached_input_tokens: 0 });
    return { session, sources };
  };
  const report = sessionRecovery([
    delivery('private-a', 2),
    delivery('private-a', 8, true),
    delivery('private-b', 3),
  ]);
  assert.equal(report.sessions, 2);
  assert.equal(report.all.pairs, 3);
  assert.equal(report.firstPerSession.pairs, 2);
  assert.equal(report.firstPerSession.inputDelta, -1500);
  assert.equal(report.firstPerSession.freshDelta, 1700);
  assert.equal(report.firstPerSession.beforeFresh, 800);
  assert.equal(report.firstPerSession.afterFresh, 2500);
  assert.equal(report.firstPerSession.freshSavingsPct, -212.5);
  assert.equal(report.firstPerSession.firstFreshDelta, 340);
  assert.equal(report.firstPerSession.remainingFourFreshDelta, 1360);
  assert.equal(sessionRecovery([]).all.freshSavingsPct, null);
  assert.equal(report.firstPerSession.lowerFresh, 0);
  assert.equal(report.firstPerSession.lowerInput, 2);
  assert.equal(report.firstPerSession.withAroundAfter, 0);
  assert.equal(report.sessionsWithAroundAfter, 1);
  assert.equal(report.sessionsWithBudgetAfter, 1);
  assert.equal(report.firstPerSession.withBudgetAfter, 0);
  assert.equal(report.all.withBudgetAfter, 1);
  assert.equal(report.all.readBytesAfter, 4);
  const { rereads } = delivery('private-c', 1, true).sources;
  assert.equal(rereads.showOutputs, 1);
  assert.equal(rereads.aroundOutputs, 1);
  assert.equal(rereads.budgetOutputs, 1);
  assert.equal(report.all.inputDelta, report.all.freshDelta + report.all.cachedDelta);
  assert.equal(sessionRecovery([]).all.inputDeltaRange, null);
  assert.doesNotMatch(JSON.stringify(report), /private/);
});

test('recovery compares five complete calls on each side, separating the first input', () => {
  const sources = contextSources();
  const runCalls = (n: number, scale: number) => {
    for (let i = 0; i < n; i++) sources.usage(usage(scale));
  };
  runCalls(1, 90);
  runCalls(5, 1);
  sources.reset('compacted');
  sources.item({ type: 'message', role: 'developer', content: 'private' });
  runCalls(1, 10);
  runCalls(3, 2);
  assert.equal(summarizeSources([{ sources }]).recovery.firstAfter.meanFresh, null);
  runCalls(1, 2);
  runCalls(2, 99);
  const r = summarizeSources([{ sources }]).recovery;
  assert.equal(r.pairs, 1);
  assert.equal(r.higherFreshAfter, 1);
  assert.equal(r.nextFour.medianFresh, 40);
  assert.equal(r.before.meanFresh, 20);
  assert.equal(r.firstAfter.meanFresh, 200);
  assert.equal(r.firstAfter.withDeveloper, 1);
  assert.equal(r.nextFour.withDeveloper, 0);
  assert.equal(r.nextFour.meanFresh, 40);
  assert.equal(r.nextFour.cached + r.nextFour.fresh, r.nextFour.input);
});

test('recovery excludes interrupted windows, profile switches and other turns', () => {
  for (const reason of ['compacted', 'profileChange'] as const) {
    const sources = contextSources();
    for (let i = 0; i < 5; i++) sources.usage(usage(1));
    sources.reset('compacted');
    sources.usage(usage(2));
    sources.reset(reason);
    for (let i = 0; i < 5; i++) sources.usage(usage(3));
    sources.reset('compacted');
    const other = contextSources();
    for (let i = 0; i < 5; i++) other.usage(usage(4));
    assert.equal(summarizeSources([{ sources }, { sources: other }]).recovery.pairs, 0);
  }
});

test('associates the next input with a result, retaining overlaps and UTF-8 text only', () => {
  const a = fixture('private-a');
  const read = 'rg private';
  const item = (p: object) => event('response_item', p);
  a.splice(4, 0, item({ type: 'custom_tool_call', call_id: 'x', name: 'exec', input: read }));
  a.splice(
    6,
    0,
    item({
      type: 'custom_tool_call_output',
      call_id: 'x',
      output: [
        { type: 'text', text: 'á' },
        { type: 'image', data: 'private' },
      ],
    }),
    item({ type: 'message', role: 'developer', content: [{ text: 'next' }] }),
  );
  const report = run(a, a);
  assert.equal(report.sources.bytes.toolInput, Buffer.byteLength(read));
  assert.equal(report.sources.bytes.toolOutput, 2);
  assert.equal(report.sources.bytes.developer, 4);
  const groups = report.sources.byPrecedingResult;
  assert.deepEqual(groups.execWithRead, {
    calls: 1,
    fresh: 20,
    withDeveloper: 1,
    meanInputDelta: 0,
  });
  assert.equal(groups.first.meanInputDelta, null);
  assert.equal(
    Object.values(groups).reduce((n, r) => n + r.fresh, 0),
    report.delivered.meanFresh,
  );
  assert.doesNotMatch(JSON.stringify(report), /private/);
});

test('retained context is counted once without exporting messages or definitions', () => {
  const rows = fixture('private');
  const agents = '# AGENTS.md instructions for private á';
  const msg = (role: string, ...texts: string[]) => ({
    type: 'message',
    role,
    content: texts.map((text) => ({ text })),
  });
  const tools = [
    { name: 'private-tool' },
    { name: 'functions', description: 'private-á' },
    { name: '__proto__' },
  ];
  rows.splice(
    4,
    0,
    event('compacted', {
      replacement_history: [
        msg('user', agents, '<environment_context>', 'private-user'),
        msg('developer', '<skills_instructions>', '<tools>', 'private-dev'),
        { type: 'additional_tools', tools },
        { type: 'compaction', encrypted_content: 'private' },
        { type: 'function_call_output', output: 'á' },
        null,
      ],
    }),
    event('response_item', msg('developer', 'private-next', '<command_sessions>')),
  );
  const result = run(rows, rows).reinjection;
  assert.equal(result.calls, 1);
  assert.equal(result.sessions, 1);
  assert.equal(result.fresh, 20);
  assert.equal(result.cached, 80);
  assert.equal(result.bytes.agents, Buffer.byteLength(agents));
  assert.equal(result.bytes.additionalToolsJson, Buffer.byteLength(JSON.stringify(tools)));
  assert.equal(result.additionalToolBytes.functions, Buffer.byteLength(JSON.stringify(tools[1])));
  assert.equal(result.additionalToolBytes.framing, 4);
  assert.equal(
    Object.values(result.additionalToolBytes).reduce((a, b) => a + b),
    result.bytes.additionalToolsJson,
  );
  assert.equal(result.bytes.toolResults, 2);
  assert.equal(result.present.skills, 1);
  assert.equal(result.present.toolCatalog, 1);
  assert.equal(result.bytes.laterDeveloper, 12);
  assert.equal(result.present.laterSessionStatus, 1);
  assert.equal(result.opaqueCompactions, 1);
  assert.equal(result.otherItems, 1);
  assert.doesNotMatch(JSON.stringify(result), /private/);
});

test('pending history cannot cross a profile switch or another compaction', () => {
  const sources = contextSources();
  sources.reset('compacted', [{ type: 'compaction' }]);
  sources.reset('profileChange');
  sources.usage(usage(1));
  assert.equal(sources.reinjection.calls.length, 0);
  sources.reset('compacted', [{ type: 'compaction' }]);
  sources.reset('compacted');
  sources.usage(usage(1));
  assert.equal(sources.reinjection.calls[0].history, false);
  assert.equal(sources.reinjection.calls[0].inventory.opaqueCompactions, 0);
});

test('the retained manual is compared by body, independently of session date or byte count', () => {
  const make = (id: string, body: string, copies = 1) => {
    const rows = fixture(id, 'private-session');
    const text =
      '# AGENTS.md instructions for private\n\n<INSTRUCTIONS>\n' + body + '\n</INSTRUCTIONS>';
    rows.splice(
      4,
      0,
      event('compacted', {
        replacement_history: Array(copies).fill({
          type: 'message',
          role: 'user',
          content: [{ text }],
        }),
      }),
    );
    return rows.join('\n');
  };
  const report = completedTasks(
    [make('a', 'one\ntwo'), make('b', 'one\ntwo'), make('c', 'one\nsix'), make('d', 'one\ntwo', 2)],
    process.cwd(),
    1000,
    4000,
    'one\r\ntwo\r\n',
  );
  assert.deepEqual(report.reinjection.manual.current, {
    calls: 2,
    sessions: 1,
    meanFreshFirstPerSession: 20,
  });
  assert.equal(report.reinjection.manual.different.calls, 1);
  assert.equal(report.reinjection.manual.unknown.calls, 1);
  assert.deepEqual(report.reinjection.manual.matchedRequests, []);
  assert.doesNotMatch(JSON.stringify(report.reinjection), /private/);
});

test('manual comparison counts one first call per independent session and matching request', () => {
  const make = (id: string, body: string, session = id, effort = 'medium') => {
    const rows = fixture(id, session, effort, id === 'a' ? 10 : 0);
    const text = '# AGENTS.md instructions for private\n<INSTRUCTIONS>' + body + '</INSTRUCTIONS>';
    rows.splice(
      4,
      0,
      event('compacted', {
        replacement_history: [{ type: 'message', role: 'user', content: [{ text }] }],
      }),
    );
    return rows.join('\n');
  };
  const files = [
    make('a', 'new'),
    make('b', 'new', 'a'),
    make('c', 'old'),
    make('d', 'old', 'd', 'high'),
    make('e', 'old').replace('private-request', 'other'),
    make('f', 'old', 'mixed'),
    make('g', 'new', 'mixed'),
    make('h', 'new').replace(
      user('private-request'),
      [user('private-request'), user('more')].join('\n'),
    ),
  ];
  const { manual } = completedTasks(files, process.cwd(), 1000, 4000, 'new').reinjection;
  assert.deepEqual(manual.matchedRequests, [
    {
      currentSessions: 1,
      differentSessions: 1,
      currentMeanFresh: 10,
      differentMeanFresh: 20,
      freshDelta: -10,
    },
  ]);
});

test('observed compactions reset context, pending evidence and input deltas', () => {
  const a = fixture('a');
  a.splice(
    5,
    0,
    event('response_item', { type: 'function_call_output', call_id: 'missing', output: 'text' }),
    event('compacted', {}),
  );
  const r = run(a);
  assert.equal(r.delivered.compactions, 1);
  assert.deepEqual(r.sources.byPrecedingResult.compacted, {
    calls: 1,
    fresh: 20,
    withDeveloper: 0,
    meanInputDelta: null,
  });
  assert.equal(r.sources.byPrecedingResult.unmatchedTool, undefined);
});
const user = (text: string) =>
  event('response_item', {
    type: 'message',
    role: 'user',
    content: [{ type: 'input_text', text }],
  });
function fixture(id: string, session = id, effort = 'medium', extraCachedFirst = 0) {
  const turn = { turn_id: id, root_turn_id: id };
  return [
    event('session_meta', { id: session, cwd: process.cwd(), thread_source: 'user' }),
    event('event_msg', { ...turn, type: 'task_started' }, 1000),
    event('turn_context', { ...turn, model: 'model', effort }),
    user('private-request'),
    ...[1, 2].map((n) =>
      event('token_usage_record', {
        ...turn,
        response_id: String(n),
        usage: { ...usage(1), cached_input_tokens: 80 + (n === 1 ? extraCachedFirst : 0) },
        turn_token_usage: { ...usage(n), cached_input_tokens: 80 * n + extraCachedFirst },
      }),
    ),
    event(
      'event_msg',
      { ...turn, type: 'task_complete', last_agent_message: 'private-answer' },
      3000,
    ),
  ];
}
const run = (...files: string[][]) =>
  completedTasks(
    files.map((rows) => rows.join('\n')),
    process.cwd(),
    1000,
    4000,
  );

test('startup compares only exact manuals on first calls of independent matching sessions', () => {
  const manual = (body: string) =>
    user('# AGENTS.md instructions for private\n<INSTRUCTIONS>' + body + '</INSTRUCTIONS>');
  const make = (id: string, body: string, effort = 'medium', cached = 0) => {
    const rows = fixture(id, id, effort, cached);
    rows.splice(3, 0, manual(body));
    return rows;
  };
  const report = (...sets: string[][]) =>
    completedTasks(
      sets.map((s) => s.join('\n')),
      process.cwd(),
      1000,
      4000,
      'new\nmanual',
      'old',
    ).startup;
  const a = make('private-a', 'old'),
    b = make('private-b', 'new\r\nmanual', 'medium', 8);
  const other = make('private-c', 'new\nmanual', 'high');
  const result = report(a, a, b, other, make('d', 'older'));
  assert.deepEqual(result, {
    baseline: 1,
    current: 2,
    unknown: 1,
    ineligible: 0,
    firstCallFresh: { baseline: 20, current: 32 },
    matchedRequests: [
      {
        currentSessions: 1,
        baselineSessions: 1,
        currentMeanFresh: 12,
        baselineMeanFresh: 20,
        freshSaved: 8,
      },
    ],
  });
  assert.ok(!JSON.stringify(result).includes('private'));
  assert.equal(run(a, b).startup, undefined);
  assert.deepEqual(report(a)?.firstCallFresh, { baseline: 20, current: null });
  const moreExpensive = make('private-costly', 'old', 'medium', 12);
  assert.equal(report(moreExpensive, b)?.matchedRequests[0].freshSaved, -4);
  assert.throws(() => completedTasks([], process.cwd(), 1000, 4000, 'same', 'same'));
  const duplicate = [...b];
  duplicate.splice(3, 0, manual('other'));
  const late = fixture('late');
  late.splice(5, 0, manual('new\nmanual'));
  const oldStart = [...a];
  oldStart[1] = oldStart[1].replace('01.000Z', '00.000Z');
  const followup = [...b];
  followup.splice(-1, 0, user('extra'));
  for (const candidate of [
    other,
    duplicate,
    late,
    followup,
    b.slice(0, -1),
    [...oldStart, ...b.slice(1)],
  ])
    assert.deepEqual(report(a, candidate)?.matchedRequests, []);
  assert.equal(report(duplicate, late)?.ineligible, 2);
});

test('terminal cuts measure only adjacent complete five-call windows in the same rollout', () => {
  function turn(id: string, effort = 'medium', count = 5) {
    const rows = fixture(id, 'session', effort);
    rows.splice(
      4,
      2,
      ...Array.from({ length: count }, (_, i) =>
        event('token_usage_record', {
          turn_id: id,
          response_id: String(i),
          usage: usage(i + 1),
          turn_token_usage: usage(((i + 1) * (i + 2)) / 2),
        }),
      ),
    );
    return rows;
  }
  const a = turn('a', 'medium', 6);
  a.splice(-1, 0, event('compacted', {}));
  const next = (rows: string[]) =>
    rows.slice(1).map((line) => {
      const item = JSON.parse(line);
      return event(item.type, item.payload, 3000);
    });
  const b = next(turn('b', 'medium', 6));
  const joined = [...a, ...b];
  const report = recoverySummary(run(joined, joined));
  assert.deepEqual(report.crossTurn, {
    terminalCuts: 1,
    pairs: 1,
    beforeFresh: 400,
    afterFresh: 300,
  });
  assert.equal(report.paired, null);
  assert.equal(run(a, turn('b')).crossTurn.pairs, 0);
  for (const rest of [
    next(turn('b', 'high')),
    next(turn('b', 'medium', 4)),
    [...next(turn('c')).slice(0, -1), event('event_msg', { type: 'turn_aborted' }, 3000), ...b],
    [...b.slice(0, 4), event('compacted', {}, 3000), ...b.slice(4)],
    ['invalid', ...b],
    b.slice(0, -1),
  ])
    assert.equal(run([...a, ...rest]).crossTurn.pairs, 0);
});

test('matches identical requests in independent sessions, not copies, profile changes or repeated turns', () => {
  const a = fixture('private-a'),
    b = fixture('private-b');
  const other = fixture('private-c', 'private-a');
  assert.equal(
    run(a, a, other, fixture('private-d', 'private-d', 'high')).sameInitialRequest.length,
    0,
  );
  const r = run(a, b, a);
  assert.equal(r.delivered.tasks, 2);
  assert.equal(r.excluded.duplicates, 1);
  assert.equal(r.delivered.meanFresh, 40);
  assert.equal(r.delivered.meanTotal, 220);
  assert.equal(r.delivered.meanOutput, 20);
  assert.equal(r.sameInitialRequest[0].identicalSequences, 1);
  assert.doesNotMatch(JSON.stringify(r), /private/);
  b.splice(4, 0, user('clarification'));
  assert.equal(run(a, b).sameInitialRequest[0].identicalSequences, 0);
  a.splice(4, 0, user('clarification'));
  assert.equal(run(a, b).sameInitialRequest[0].identicalSequences, 1);
});

test('rejects incomplete accounting, interruptions and missing answers', () => {
  const a = fixture('a'),
    b = fixture('b'),
    c = fixture('c'),
    d = fixture('d'),
    e = fixture('e');
  a.splice(4, 1);
  b.pop();
  c[6] = event('event_msg', { type: 'turn_aborted', turn_id: 'c' });
  d[6] = event('event_msg', { type: 'task_complete', turn_id: 'd', last_agent_message: ' ' });
  e[5] = e[4];
  const r = run(a, b, c, d, e);
  assert.equal(r.delivered.meanFresh, null);
  assert.deepEqual(r.excluded, {
    invalid: 2,
    partial: 1,
    aborted: 1,
    noAnswer: 1,
    duplicates: 0,
    malformed: 0,
  });
});

test('skips forks, other projects, subagents and turns crossing the window', () => {
  const files = [{ forked_from_id: 'x' }, { cwd: 'elsewhere' }, { thread_source: 'subagent' }].map(
    (overrides, i) => {
      const a = fixture('skip' + i);
      a[0] = event('session_meta', {
        id: 'session',
        cwd: process.cwd(),
        thread_source: 'user',
        ...overrides,
      });
      return a;
    },
  );
  const partial = fixture('partial');
  partial[6] = event(
    'event_msg',
    { type: 'task_complete', turn_id: 'partial', last_agent_message: 'answer' },
    4000,
  );
  assert.equal(run(...files, partial).delivered.tasks, 0);
});

test('reread hints compare adjacent segments and stop after five inputs or a profile change', () => {
  const sources = contextSources();
  const read = (output: string, input = 'rg private src/demo.ts') => {
    sources.item({ type: 'custom_tool_call', name: 'exec', input, call_id: 'x' });
    sources.item({ type: 'custom_tool_call_output', output, call_id: 'x' });
  };
  read('á');
  sources.reset('compacted');
  read('á');
  read('different', 'Get-Content src/demo.ts');
  for (let i = 0; i < 5; i++) sources.usage(usage(1));
  read('á');
  sources.reset('compacted');
  sources.reset('profileChange');
  read('á');
  const report = summarizeSources([{ sources }]);
  assert.deepEqual(report.firstFiveAfterCompaction, {
    showOutputs: 0,
    aroundOutputs: 0,
    budgetOutputs: 0,
    readHints: 2,
    withRepeatedPathHint: 2,
    repeatedInputs: 1,
    identicalResults: 1,
    identicalBytes: 2,
  });
  assert.doesNotMatch(JSON.stringify(report), /private|different/);
});
