#!/usr/bin/env node
/**
 * Unit Tests: json-io (único lector JSON de disco)
 *
 * Fija los tres contratos explícitos que reemplazaron a 10 variantes locales:
 *   - readJsonOrThrow: lanza si falta, no se puede leer o el JSON es inválido.
 *   - readJsonOrNull:  null si falta, está vacío, no se puede leer o es inválido.
 *   - readJsonSafe:    el fallback en los mismos casos que readJsonOrNull.
 * Incluye tolerancia a BOM (editores Windows) en los tres.
 */

import { test } from 'node:test';
import assert from 'node:assert';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readJsonOrThrow, readJsonOrNull, readJsonSafe } from '../../src/core/json-io.ts';

function withDir<T>(fn: (dir: string) => T): T {
  const dir = mkdtempSync(join(tmpdir(), 'json-io-test-'));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('readJsonOrThrow: parsea un JSON válido', () => {
  withDir((dir) => {
    const file = join(dir, 'ok.json');
    writeFileSync(file, JSON.stringify({ a: 1, nested: { b: 'x' } }), 'utf-8');
    const parsed = readJsonOrThrow<{ a: number; nested: { b: string } }>(file);
    assert.strictEqual(parsed.a, 1);
    assert.strictEqual(parsed.nested.b, 'x');
  });
});

test('readJsonOrThrow: tolera BOM al inicio', () => {
  withDir((dir) => {
    const file = join(dir, 'bom.json');
    writeFileSync(file, '\uFEFF{"ok":true}', 'utf-8');
    assert.deepStrictEqual(readJsonOrThrow(file), { ok: true });
  });
});

test('readJsonOrThrow: lanza si el archivo falta', () => {
  withDir((dir) => {
    assert.throws(() => readJsonOrThrow(join(dir, 'missing.json')));
  });
});

test('readJsonOrThrow: lanza si el JSON es inválido', () => {
  withDir((dir) => {
    const file = join(dir, 'bad.json');
    writeFileSync(file, '{ nope', 'utf-8');
    assert.throws(() => readJsonOrThrow(file));
  });
});

test('readJsonOrNull: null si falta, vacío o inválido', () => {
  withDir((dir) => {
    const empty = join(dir, 'empty.json');
    const bad = join(dir, 'bad.json');
    writeFileSync(empty, '   \n', 'utf-8');
    writeFileSync(bad, '{ nope', 'utf-8');
    assert.strictEqual(readJsonOrNull(join(dir, 'missing.json')), null);
    assert.strictEqual(readJsonOrNull(empty), null);
    assert.strictEqual(readJsonOrNull(bad), null);
  });
});

test('readJsonOrNull: devuelve el valor de un JSON válido', () => {
  withDir((dir) => {
    const file = join(dir, 'ok.json');
    writeFileSync(file, '\uFEFF{"n":42}', 'utf-8');
    assert.deepStrictEqual(readJsonOrNull(file), { n: 42 });
  });
});

test('readJsonSafe: devuelve el fallback en falta/vacío/inválido', () => {
  withDir((dir) => {
    const empty = join(dir, 'empty.json');
    const bad = join(dir, 'bad.json');
    writeFileSync(empty, '', 'utf-8');
    writeFileSync(bad, '[]]', 'utf-8');
    const fallback = { fallback: true };
    assert.strictEqual(readJsonSafe(join(dir, 'missing.json'), fallback), fallback);
    assert.strictEqual(readJsonSafe(empty, fallback), fallback);
    assert.strictEqual(readJsonSafe(bad, fallback), fallback);
  });
});

test('readJsonSafe: devuelve el valor parseado cuando el archivo es válido', () => {
  withDir((dir) => {
    const file = join(dir, 'ok.json');
    writeFileSync(file, JSON.stringify({ v: 'real' }), 'utf-8');
    assert.deepStrictEqual(readJsonSafe(file, { v: 'fallback' }), { v: 'real' });
  });
});
