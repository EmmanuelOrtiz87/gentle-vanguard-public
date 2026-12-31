import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  engramExecutable,
  labEnvironment,
  runNativeLab,
  compareTransfers,
} from '../../src/knowledge/engram-native-lab.js';

test('Engram lab isolates credentials, local services, cloud sync and update checks', () => {
  const env = labEnvironment('synthetic', {
    ENGRAM_URL: 'sentinel',
    ENGRAM_TOKEN: 'sentinel',
    ENGRAM_DATA_DIR: 'sentinel',
    HOME: 'sentinel',
    ENGRAM_CLOUD_AUTOSYNC: '1',
    OTHER: 'sentinel',
  });
  assert.equal(env.ENGRAM_DATA_DIR, 'synthetic');
  assert.equal(env.ENGRAM_NO_UPDATE_CHECK, '1');
  assert.equal(env.ENGRAM_CLOUD_AUTOSYNC, '0');
  assert.ok(!Object.values(env).includes('sentinel'));
  assert.equal(env.ENGRAM_URL, undefined);
  assert.equal(env.ENGRAM_TOKEN, undefined);
});

test('content, identity and edge drift fail even if the counts do not change', () => {
  const graph = {
    sessions: [{ id: 's' }],
    observations: [{ sync_id: 'a', content: 'old' }],
    prompts: [],
    relations: [{ source_id: 'a', target_id: 'b' }],
  };
  for (const altered of [
    { ...graph, observations: [{ sync_id: 'b', content: 'old' }] },
    { ...graph, observations: [{ sync_id: 'a', content: 'new' }] },
    { ...graph, relations: [{ source_id: 'b', target_id: 'a' }] },
    { ...graph, observations: [...graph.observations, ...graph.observations] },
  ]) {
    assert.throws(() => compareTransfers(graph, altered, altered), /first import/);
    assert.throws(() => compareTransfers(graph, graph, altered), /replay/);
  }
});

test(
  'native Engram export and two imports preserve logical identities and reference targets',
  { skip: engramExecutable() ? false : 'Engram CLI unavailable' },
  () => {
    const result = runNativeLab();
    assert.equal(result.status, 'PASS');
    assert.deepEqual(result.counts, { sessions: 2, observations: 5, prompts: 1, relations: 2 });
    assert.equal(result.deleted, 1);
    assert.equal(result.superseded, 1);
    assert.equal(result.brokenReferences, 0);
    assert.equal(result.source, result.first);
    assert.equal(result.first, result.replay);
    assert.equal(result.addedOnReplay, 0);
    assert.ok(result.version.startsWith('engram '));
  },
);
