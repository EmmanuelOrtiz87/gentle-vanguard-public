#!/usr/bin/env node
/**
 * Unit Tests: token-spike-guard invariants
 *
 * Regression guard for the "checkpoint storm" observed at session boot
 * (2026-11-30): four "Creating checkpoint" lines 10s apart, four 30s
 * timeouts and four "Checkpoint failed with code null" errors for a single
 * threshold crossing.
 *
 * Classes encoded here:
 *   1. No npm/npx indirection for checkpoint:create (ghost-window NIETO +
 *      slow spawn under load).
 *   2. stdio 'ignore' for the checkpoint child: create prints a ~850KB
 *      manifest; with 'pipe' nobody drains it, the child blocks on a full
 *      pipe buffer and dies by timeout.
 *   3. The alert transition is recorded BEFORE the slow checkpoint action
 *      and the loop skips overlapping ticks (setInterval does not await).
 */

import { test } from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(import.meta.url), '..', '..', '..');
const SOURCE = readFileSync(resolve(ROOT, 'src', 'tokens', 'token-spike-guard.ts'), 'utf-8');

test('checkpoint no pasa por npm/npx (sin NIETO ni doble spawn)', () => {
  assert.ok(
    !SOURCE.includes("'checkpoint:create'"),
    'el guard no debe lanzar `npm run checkpoint:create` (npx tsx relanza un nieto)',
  );
  assert.ok(SOURCE.includes('runNpxTsx('), 'el checkpoint se lanza con runNpxTsx');
});

test('checkpoint con stdio ignore (el hijo emite ~850KB y nadie drena el pipe)', () => {
  assert.ok(
    SOURCE.includes("stdio: 'ignore'"),
    "stdio 'ignore' evita el bloqueo del hijo al llenar el buffer del pipe",
  );
  assert.ok(
    !/runNpxTsx\([^)]*checkpoint-manager[^)]*stdio:\s*'pipe'/.test(SOURCE),
    'el spawn del checkpoint no puede quedar con stdio pipe',
  );
});

test('la transicion de nivel se registra antes del checkpoint y el loop no se solapa', () => {
  const mark = SOURCE.indexOf('state.lastAlertLevel = alertLevel');
  const awaitCheckpoint = SOURCE.indexOf('await createCheckpoint(');
  assert.ok(mark !== -1 && awaitCheckpoint !== -1, 'ambas lineas existen');
  assert.ok(
    mark < awaitCheckpoint,
    'lastAlertLevel debe actualizarse antes de esperar el checkpoint (evita storm)',
  );
  assert.ok(SOURCE.includes('inFlight'), 'guardLoop debe tener guard de reentrancia');
  assert.ok(SOURCE.includes('inFlight = false'), 'el guard de reentrancia se libera en finally');
});
