import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import {
  getConfigStats,
  loadConfigFile,
  validateAgainstSchema,
} from '../../src/core/config-loader.js';

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'gv-config-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'local'));
  writeFileSync(join(dir, 'sample.json'), '{"nested":{"source":"canon"},"extra":1}');
  return dir;
}

test('warm reads recompute defaults and local precedence per caller', (t) => {
  const dir = fixture(t);
  const local = join(dir, 'local', 'sample.json');
  writeFileSync(local, '{"nested":{"source":"local"}}');
  const read = (id: number, noLocal = false) =>
    loadConfigFile('sample', { dir, defaults: { id }, noLocal }).data;
  const hits = getConfigStats().hits;
  assert.deepEqual(read(1), { id: 1, nested: { source: 'local' }, extra: 1 });
  assert.deepEqual(read(2), { id: 2, nested: { source: 'local' }, extra: 1 });
  assert.ok(getConfigStats().hits > hits);
  assert.deepEqual(read(3, true), { id: 3, nested: { source: 'canon' }, extra: 1 });
  writeFileSync(local, '{"nested":{"source":"edited"}}');
  assert.deepEqual(read(4), { id: 4, nested: { source: 'edited' }, extra: 1 });
  unlinkSync(local);
  assert.deepEqual(read(5), { id: 5, nested: { source: 'canon' }, extra: 1 });
});

test('cached source stays private and never resurfaces after removal or invalid input', (t) => {
  const dir = fixture(t);
  const read = () => loadConfigFile<{ nested?: { source: string } }>('sample', { dir });
  read().data.nested!.source = 'modified';
  assert.equal(read().data.nested?.source, 'canon');
  const file = join(dir, 'sample.json');
  unlinkSync(file);
  assert.equal(read().source, '');
  writeFileSync(file, '{');
  assert.match(read().warnings.join(), /parse error/);
  assert.equal(read().source, '');
});

test('validation on cache hits honors the requested schema and validation flag', (t) => {
  const dir = fixture(t);
  writeFileSync(join(dir, 'sample.schema.json'), '{"required":["missing"]}');
  assert.deepEqual(loadConfigFile('sample', { dir, validate: false }).warnings, []);
  const warnings = loadConfigFile('sample', { dir }).warnings;
  assert.match(warnings.join(), /missing/);
  assert.deepEqual(loadConfigFile('sample', { dir }).warnings, warnings);
  assert.deepEqual(loadConfigFile('sample', { dir, validate: false }).warnings, []);
  writeFileSync(join(dir, 'sample.schema.json'), '{"required":["nested"]}');
  assert.deepEqual(loadConfigFile('sample', { dir }).warnings, []);
  writeFileSync(
    join(dir, 'sample.schema.json'),
    '{"properties":{"nested":{}},"additionalProperties":false}',
  );
  assert.match(loadConfigFile('sample', { dir }).warnings.join(), /extra/);
});

test('strict objects reject unknown keys even without a properties map', () => {
  assert.equal(validateAgainstSchema({ a: 1 }, { additionalProperties: false }).length, 1);
  assert.equal(
    validateAgainstSchema({ a: 1 }, { additionalProperties: { type: 'string' } }).length,
    1,
  );
  assert.deepEqual(validateAgainstSchema({ a: 1 }, { additionalProperties: true }), []);
});

test('declared keys and every matching pattern apply together before additionalProperties', () => {
  const schema = {
    properties: { fixed: { type: 'number' }, GV: { minimum: 1 } },
    patternProperties: { '^[A-Z]+$': { type: 'integer' }, '^G': { maximum: 2 } },
    additionalProperties: false,
  };
  assert.deepEqual(validateAgainstSchema({ fixed: 0, GV: 1, QA: 4 }, schema), []);
  assert.match(validateAgainstSchema({ GV: 0 }, schema).join(), /minimum/);
  assert.match(validateAgainstSchema({ GV: 3 }, schema).join(), /maximum/);
  assert.match(validateAgainstSchema({ QA: 'no' }, schema).join(), /integer/);
  assert.match(validateAgainstSchema({ other: 1 }, schema).join(), /other/);
  assert.match(
    validateAgainstSchema({}, { patternProperties: { '[': {} } }).join(),
    /patternProperties/,
  );
});
