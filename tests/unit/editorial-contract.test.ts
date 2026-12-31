import test from 'node:test';
import assert from 'node:assert/strict';
import { editorialContract } from '../../src/agents/editorial-contract.js';
import { LOCAL_EDITORIAL_MODEL as model } from '../../src/agents/editorial-local.js';
import { checkEvidence } from '../../src/orchestration/editorial-synthesis.js';
const normal = { status: 'draft', text: 'Informe listo.', limitations: [] };
test('strict Qwen drafts reject wrappers, unknown keys and missing text', () => {
  for (const op of ['draft', 'summary', 'rewrite']) {
    const contract = editorialContract(model, op)!;
    assert.equal(contract.format.additionalProperties, false);
    assert.deepEqual(contract.parse(JSON.stringify(normal)), normal);
    assert.equal(
      contract.parse(JSON.stringify({ ...normal, status: 'blocked', text: '' })).status,
      'blocked',
    );
    for (const raw of [
      'prefix ' + JSON.stringify(normal),
      ...[
        { ...normal, extra: true },
        { ...normal, text: ' ' },
        { ...normal, limitations: [1] },
        { ...normal, status: 'pass' },
      ].map((x) => JSON.stringify(x)),
    ])
      assert.throws(() => contract.parse(raw));
  }
});
test('synthesis keeps strict literal evidence per source and semantic checks', () => {
  const c = editorialContract(model, 'synthesis')!;
  const entry = { sourceId: 'F1', quote: 'Informe listo.' };
  const reply = { ...normal, evidence: [entry] };
  assert.deepEqual(c.parse(JSON.stringify(reply)), reply);
  assert.throws(() => c.parse(JSON.stringify(normal)));
  assert.throws(() => c.parse(JSON.stringify({ ...normal, evidence: [{ ...entry, extra: 1 }] })));
  assert.ok(checkEvidence([{ id: 'F1', name: 'A', text: 'Otro texto.' }], reply.evidence).length);
});
test('other operations and providers keep their existing format', () => {
  assert.equal(editorialContract(model, 'translation'), undefined);
  assert.equal(editorialContract('other', 'draft'), undefined);
});
