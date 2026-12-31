import test from 'node:test';
import assert from 'node:assert/strict';
import { verify, sign } from 'node:crypto';
import { mkdtempSync, writeFileSync, readFileSync, statSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { generateKeyPair, signStatement, verifyEnvelope } from '../../src/security/slsa-signer.js';
import { detectGitCommit } from '../../src/security/slsa-provenance.js';
test('DSSEv1 interoperates with an independent PAE construction and rejects raw signatures', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'gv-dsse-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const keys = generateKeyPair(dir);
  assert.throws(() => generateKeyPair(dir));
  if (process.platform !== 'win32') assert.equal(statSync(keys.privateKey).mode & 0o777, 0o600);
  const input = join(dir, 'input.json');
  writeFileSync(input, '{"message":"válido"}');
  const env = signStatement(input, keys.privateKey, join(dir, 'out.json'));
  const bytes = Buffer.from(env.payload, 'base64');
  const encoded = Buffer.from(
    'DSSEv1 28 application/vnd.in-toto+json ' + bytes.length + ' ' + bytes.toString(),
  );
  assert.ok(
    verify(
      null,
      encoded,
      readFileSync(keys.publicKey),
      Buffer.from(env.signatures[0].sig, 'base64'),
    ),
  );
  env.signatures[0].sig = sign(null, bytes, readFileSync(keys.privateKey)).toString('base64');
  assert.equal(verifyEnvelope(env, keys.publicKey).valid, false);
  assert.match(detectGitCommit(), /^[a-f0-9]{40,64}$/);
});
