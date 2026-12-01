#!/usr/bin/env node
/**
 * Unit Tests: catch-swallow-gate (ratchet de la política de errores)
 *
 * Contrato: `catch {}` / `catch (e) { }` (sin sentencia y sin comentario) es
 * silencio y crece el ratchet; un catch con comentario documenta la ignorancia
 * deliberada y no cuenta; el baseline falla si el total sube o si el silencio
 * se mueve a un archivo sin marca.
 */

import { test } from 'node:test';
import assert from 'node:assert';
import {
  scanSource,
  compareWithBaseline,
  parseBaseline,
} from '../../src/tools/catch-swallow-gate.ts';

test('scanSource: detecta catch vacío simple y con binding', () => {
  const text = [
    'try { a(); } catch {}',
    'try { b(); } catch (error) { }',
    'try { c(); } catch (e) {',
    '}',
  ].join('\n');
  assert.deepStrictEqual(scanSource(text), [1, 2, 3]);
});

test('scanSource: un comentario documenta la ignorancia y no cuenta', () => {
  const text = [
    'try { a(); } catch {',
    '  // best-effort: el pidfile puede haber sido borrado por el proceso',
    '}',
    'try { b(); } catch { /* log best-effort */ }',
  ].join('\n');
  assert.deepStrictEqual(scanSource(text), []);
});

test('scanSource: catch con sentencia no cuenta', () => {
  const text = [
    'try { a(); } catch { log("falló"); }',
    'try { b(); } catch (e) { throw e; }',
    'try { c(); } catch (e) { return null; }',
  ].join('\n');
  assert.deepStrictEqual(scanSource(text), []);
});

test('parseBaseline: total y conteo por archivo', () => {
  const parsed = parseBaseline(['# comentario', 'total=3', 'src/a.ts=2', 'src/b.ts=1'].join('\n'));
  assert.deepStrictEqual(parsed, { total: 3, files: { 'src/a.ts': 2, 'src/b.ts': 1 } });
  assert.strictEqual(parseBaseline('# sin total'), null);
});

test('ratchet: mismo total por archivo pasa', () => {
  const report = compareWithBaseline(new Map([['src/a.ts', 2]]), {
    total: 2,
    files: { 'src/a.ts': 2 },
  });
  assert.strictEqual(report.ok, true);
  assert.deepStrictEqual(report.regressions, []);
});

test('ratchet: total mayor bloquea y nombra el archivo', () => {
  const report = compareWithBaseline(new Map([['src/a.ts', 3]]), {
    total: 2,
    files: { 'src/a.ts': 2 },
  });
  assert.strictEqual(report.ok, false);
  assert.deepStrictEqual(report.regressions, [{ file: 'src/a.ts', current: 3, baseline: 2 }]);
});

test('ratchet: mover el silencio a un archivo sin marca bloquea', () => {
  const report = compareWithBaseline(new Map([['src/nuevo.ts', 1]]), {
    total: 1,
    files: { 'src/viejo.ts': 1 },
  });
  // El total no cambia, pero el archivo nuevo no tiene marca: es deuda nueva.
  assert.strictEqual(report.ok, false);
  assert.deepStrictEqual(report.regressions, [{ file: 'src/nuevo.ts', current: 1, baseline: 0 }]);
});

test('ratchet: bajar el total reporta el shrink con la marca a fijar', () => {
  const report = compareWithBaseline(new Map(), {
    total: 1,
    files: { 'src/viejo.ts': 1 },
  });
  assert.strictEqual(report.ok, true);
  assert.deepStrictEqual(report.shrinks, [{ file: 'src/viejo.ts', current: 0, baseline: 1 }]);
});
