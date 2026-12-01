import assert from 'node:assert/strict';
import test from 'node:test';
import {
  mkdtempSync,
  rmSync,
  writeFileSync,
  mkdirSync,
  existsSync,
  readFileSync,
  appendFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  cacheKey,
  lookupCached,
  storeCached,
  readCachePolicy,
  summarizeCacheStats,
} from '../../src/tools/mcp-cache.js';

// Regresión 2026-11-27: el stack tenía capas de cache semántico HUÉRFANAS
// (orchestrator-cache-* sin un solo import) que corrían en cada arranque sin
// conectar a nada. El cache del puente es exacto (args → sha256),
// deny-by-default y con métricas — lo que la capa anterior nunca tuvo.

function makeRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'gv-mcp-cache-'));
  mkdirSync(join(root, 'config'), { recursive: true });
  mkdirSync(join(root, '.runtime'), { recursive: true });
  writeFileSync(
    join(root, 'config', 'mcp-cache-policy.json'),
    JSON.stringify({
      entries: [
        { server: 'stack', tool: 'stack_info', ttlMinutes: 5 },
        { server: 'fetch-server', tool: 'fetch_url', ttlMinutes: 30 },
      ],
    }),
    'utf-8',
  );
  return root;
}

const ROOTS: string[] = [];
function trackedRoot(): string {
  const r = makeRoot();
  ROOTS.push(r);
  return r;
}

test('cacheKey: args idénticos → misma key; args distintos → keys distintas', () => {
  const a = cacheKey('stack', 'stack_info', { x: 1, y: { z: 2 } });
  const b = cacheKey('stack', 'stack_info', { y: { z: 2 }, x: 1 });
  const c = cacheKey('stack', 'stack_info', { x: 1, y: { z: 3 } });
  assert.equal(a, b, 'orden de claves no debe cambiar la key');
  assert.notEqual(a, c);
});

test('deny-by-default: una tool sin entrada en la política NUNCA se cachea', () => {
  const root = trackedRoot();
  const outcome = { ok: true, server: 'engram', tool: 'mem_save', ms: 100 };
  assert.equal(storeCached('engram', 'mem_save', { q: 1 }, outcome, root), false);
  assert.equal(lookupCached('engram', 'mem_save', { q: 1 }, root), null);
});

test('store → lookup roundtrip con TTL vigente', () => {
  const root = trackedRoot();
  const outcome = { ok: true, server: 'stack', tool: 'stack_info', ms: 420, content: 'x' };
  assert.equal(storeCached('stack', 'stack_info', {}, outcome, root), true);
  const hit = lookupCached<typeof outcome>('stack', 'stack_info', {}, root);
  assert.ok(hit, 'debe haber hit');
  assert.equal(hit.outcome.content, 'x');
  assert.ok(hit.ageMs >= 0 && hit.ageMs < 60_000);
});

test('resultado con ok:false jamás se cachea', () => {
  const root = trackedRoot();
  assert.equal(storeCached('stack', 'stack_info', { k: 1 }, { ok: false, ms: 10 }, root), false);
  assert.equal(lookupCached('stack', 'stack_info', { k: 1 }, root), null);
});

test('TTL vencido → null y archivo borrado', () => {
  const root = trackedRoot();
  const key = cacheKey('fetch-server', 'fetch_url', { url: 'https://x' });
  const dir = join(root, '.runtime', 'mcp-cache');
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, `fetch-server__fetch_url__${key}.json`),
    JSON.stringify({
      savedAt: Date.now() - 31 * 60_000, // 31 min > TTL 30
      ttlMinutes: 30,
      outcome: { ok: true, ms: 500, content: 'stale' },
    }),
    'utf-8',
  );
  assert.equal(lookupCached('fetch-server', 'fetch_url', { url: 'https://x' }, root), null);
  assert.equal(existsSync(join(dir, `fetch-server__fetch_url__${key}.json`)), false);
});

test('summarizeCacheStats resume hits y latencia ahorrada de la ventana', () => {
  const root = trackedRoot();
  storeCached('stack', 'stack_info', { s: 1 }, { ok: true, ms: 400 }, root);
  // simular hit manual sobre el stats log
  appendFileSync(
    join(root, '.runtime', 'mcp-cache-stats.jsonl'),
    JSON.stringify({
      at: new Date().toISOString(),
      kind: 'hit',
      server: 'stack',
      tool: 'stack_info',
      msSaved: 400,
    }) + '\n',
    'utf-8',
  );
  const s = summarizeCacheStats(7, root);
  assert.ok(s.hits >= 1, 'al menos el hit simulado');
  assert.ok(s.msSavedTotal >= 400);
  assert.ok(s.byTool['stack/stack_info']);
});

test('readCachePolicy: política ausente o ilegible = mapa vacío (deny)', () => {
  const bare = mkdtempSync(join(tmpdir(), 'gv-mcp-cache-bare-'));
  ROOTS.push(bare);
  const empty = readCachePolicy(bare);
  assert.equal(empty.size, 0);
});
