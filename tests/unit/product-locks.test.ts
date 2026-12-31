import test from 'node:test';
import assert from 'node:assert/strict';
import { goCoverage, rustEvidence } from '../../src/ops/product-locks.js';
test('Go coverage requires exact module, version and content checksum', () => {
  const sum = 'demo v1.0.0 h1:' + 'A'.repeat(43) + '=';
  assert.deepEqual(goCoverage('demo v1.0.0\ndemo v1.0.0\r\n', sum), { used: 1, missing: 0 });
  for (const entry of [
    sum.replace('demo', 'demo2'),
    sum.replace('0.0', '0.1'),
    sum.replace(' h1', '/go.mod h1'),
    '',
  ])
    assert.equal(goCoverage('demo v1.0.0', entry).missing, 1);
});
test('Rust checks both local packages and presence of remote checksums', () => {
  const app = 'name="app"\nversion="1"';
  const glib = 'name="glib"\nversion="2"';
  const manifest = '[package]\n' + app + '\n[patch.crates-io]\nglib={path="backports/glib"}';
  const lock =
    '[[package]]\n' +
    app +
    '\n[[package]]\n' +
    glib +
    '\n[[package]]\nname="external"\nversion="3"\nsource="registry"\nchecksum="' +
    'a'.repeat(64) +
    '"';
  const check = (s: string) => rustEvidence(manifest, '[package]\n' + glib, s);
  assert.equal(check(lock).declaredChecksums, 1);
  for (const s of [
    lock.replace('glib', 'x'),
    lock.replace('"1"', '"4"'),
    lock.replace('checksum', 'other'),
  ])
    assert.throws(() => check(s));
});
