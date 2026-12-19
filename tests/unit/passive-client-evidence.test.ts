import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  antigravityDeclarations,
  zcodeCacheEvidence,
} from '../../src/integrations/passive-client-evidence.js';

test('ZCode compares totals without copying messages or counting duplicate requests', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'gv-cache-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const row = (requestId: string, read: number, total: number, write = 0) =>
    JSON.stringify({
      requestId,
      response: {
        text: 'private',
        usage: {
          inputTokens: 100,
          outputTokens: 10,
          cacheReadTokens: read,
          cacheWriteTokens: write,
          totalTokens: total,
        },
      },
    });
  writeFileSync(
    join(dir, 'model-io-fixture.jsonl'),
    [
      row('a', 0, 110),
      row('b', 20, 110),
      row('b', 20, 110),
      row('c', 20, 130),
      row('d', 20, 110, 5),
      row('e', -1, 110),
      '{',
    ].join('\n'),
  );
  assert.deepEqual(zcodeCacheEvidence(dir), {
    status: 'sampled',
    requests: 4,
    cacheReads: 3,
    included: 1,
    additive: 1,
    other: 1,
    skipped: 2,
    webFetchRequests: 0,
    mainTurnsWithSession: 0,
    mainTurnsWithSessionAndReads: 0,
    providerReadComparisons: 0,
    providerReadMismatches: 0,
  });
  assert.equal(zcodeCacheEvidence(null).status, 'unavailable');
  assert.equal(zcodeCacheEvidence(join(dir, 'missing')).status, 'unavailable');
});

test('separa consultas web de turnos con sesión y distingue ausencia de cero en el proveedor', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'gv-sources-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const row = (
    requestId: string,
    querySource: string,
    sessionId: string,
    read: number,
    provider?: number,
  ) =>
    JSON.stringify({
      requestId,
      querySource,
      sessionId,
      response: {
        usage: {
          inputTokens: 10,
          outputTokens: 1,
          totalTokens: 11,
          cacheReadTokens: read,
          cacheWriteTokens: 0,
        },
        providerMetadata: { anthropic: { usage: { cache_read_input_tokens: provider } } },
      },
    });
  writeFileSync(
    join(dir, 'model-io-no-session.jsonl'),
    [
      row('a', 'web_fetch_processing', '', 0, 0),
      row('a', 'web_fetch_processing', '', 0, 0),
      row('b', 'main_turn', 'privado', 2, 0),
      row('c', 'main_turn', ' ', 2),
      row('d', 'main_turn', 'privado', 0),
    ].join('\n'),
  );
  const result = zcodeCacheEvidence(dir);
  assert.equal(result.status, 'sampled');
  assert.equal(result.webFetchRequests, 1);
  assert.equal(result.mainTurnsWithSession, 2);
  assert.equal(result.mainTurnsWithSessionAndReads, 1);
  assert.equal(result.providerReadComparisons, 2);
  assert.equal(result.providerReadMismatches, 1);
  assert.doesNotMatch(JSON.stringify(result), /privado/);
});

test('Antigravity limita la lectura a parámetros declarados sin inferir valores ausentes', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'gv-declared-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const config = join(dir, 'config.json');
  assert.equal(antigravityDeclarations(config).maxTokens, null);
  writeFileSync(
    config,
    JSON.stringify({
      aiSettings: {
        temperature: 0,
        maxTokens: 8192,
        localFirst: false,
        planFirstForComplex: 'false',
        extra: 'privado',
      },
    }),
  );
  assert.deepEqual(antigravityDeclarations(config), {
    temperature: 0,
    maxTokens: 8192,
    localFirst: false,
    planFirstForComplex: null,
  });
});
