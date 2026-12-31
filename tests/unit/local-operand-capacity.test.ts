import { test } from 'node:test';
import assert from 'node:assert/strict';
import { capacity } from '../../src/tools/local-operand-capacity.js';

const gib = 2 ** 30;
const both = [{ name: 'lfm24:latest' }, { name: 'qwen2.5-coder:7b' }];
function mock(
  resident: unknown[] = [],
  installed = both,
  details: unknown = { details: { parameter_size: '7B' } },
): typeof fetch {
  return async (url, options) => {
    assert.equal(options?.redirect, 'error');
    const endpoint = String(url).replace('http://127.0.0.1:11434/api/', '');
    assert.ok(['ps', 'tags', 'show'].includes(endpoint));
    if (endpoint === 'show') return Response.json(details);
    return Response.json({ models: endpoint === 'tags' ? installed : resident });
  };
}
test('exact free memory limits without estimating reclaimable RAM', async () => {
  const low = await capacity(mock(), () => 7 * gib - 1);
  assert.equal(low.trials[1].deficitMiB, 1);
  assert.deepEqual(
    low.trials.map((x) => x.state),
    ['LOW_MEMORY', 'LOW_MEMORY'],
  );
  assert.deepEqual(
    (await capacity(mock(), () => 7 * gib)).trials.map((x) => x.state),
    ['LOW_MEMORY', 'READY'],
  );
  assert.ok((await capacity(mock(), () => 17 * gib)).trials.every((x) => x.state === 'READY'));
});
test('do not evict runners, expose unknown names or treat reported size as available memory', async () => {
  const report = await capacity(
    mock([{ name: 'private', size: 14 * gib, context_length: 16384 }], both.slice(0, 1)),
    () => 4 * gib,
  );
  assert.equal(report.trials[0].deficitMiB, 13 * 1024);
  assert.deepEqual(
    report.trials.map((x) => x.state),
    ['RESIDENT', 'ABSENT'],
  );
  assert.deepEqual(report.resident, [{ model: 'other', reportedMiB: 14336, context: 16384 }]);
});
test('failed and remote inventories never certify capacity', async () => {
  await assert.rejects(
    capacity(mock([], both, { remote_host: 'example.org', details: { parameter_size: '7B' } })),
  );
  await assert.rejects(capacity(mock([{}])));
  await assert.rejects(capacity(async () => new Response(null, { status: 503 })));
});
