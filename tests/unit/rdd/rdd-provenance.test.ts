import { readJsonOrThrow } from '../../../src/core/json-io.js';
import { verifyEnvelope, type DsseEnvelope } from '../../../src/security/slsa-signer.js';
import type { InTotoStatement } from '../../../src/security/slsa-provenance.js';
import { describe, it, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { generateReleaseProvenance, type RDDWorkflow } from '../../../src/rdd/rdd-core.ts';
import { runSync } from '../../../src/core/run-command.js';

const ROOT = resolve(import.meta.dirname, '..', '..', '..');
const files = ['gentle-vanguard-provenance.json', 'gentle-vanguard-provenance.signed.json'];
function originals() {
  return files.map((name) => {
    const path = join(ROOT, 'provenance', name);
    return existsSync(path) ? readFileSync(path) : null;
  });
}

// Keep node_modules resolvable from the child process without using production keys or outputs.
function fixture(t: TestContext) {
  const runtime = join(ROOT, '.runtime');
  mkdirSync(runtime, { recursive: true });
  const root = mkdtempSync(join(runtime, 'rdd-provenance-'));
  const before = originals();
  t.after(() => {
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
    assert.deepEqual(originals(), before);
  });
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'fixture', version: '0.0.36' }));
  mkdirSync(join(root, 'sbom'));
  writeFileSync(join(root, 'sbom', 'gentle-vanguard-sbom.json'), '{"test":true}');
  return root;
}
function makeWorkflow(overrides: Partial<RDDWorkflow> = {}): RDDWorkflow {
  return {
    workflowId: 'test-wf-001',
    status: 'completed',
    classification: { tier: 'low', score: 20, reviewLenses: 0 },
    receipt: null,
    gates: {
      'post-apply': true,
      'pre-commit': true,
      'pre-push': true,
      'pre-pr': true,
      release: true,
    },
    startedAt: '2026-08-17T00:00:00.000Z',
    completedAt: '2026-08-17T00:01:00.000Z',
    ...overrides,
  };
}

describe('generateReleaseProvenance', () => {
  it('generates an unsigned statement for the isolated SBOM alone', (t) => {
    const root = fixture(t);
    assert.equal(generateReleaseProvenance(makeWorkflow({ receipt: null }), { root }), true);
    assert.ok(existsSync(join(root, 'provenance', files[0])));
    assert.ok(!existsSync(join(root, 'provenance', files[1])));
  });

  it('returns false without throwing for a missing receipt', (t) => {
    const root = fixture(t);
    const wf = makeWorkflow({
      receipt: { id: 'nonexistent-receipt-id', candidateSha: 'abc123', approved: true },
    });
    assert.equal(generateReleaseProvenance(wf, { root }), false);
  });

  it('rejects a receipt outside the canonical receipt store without throwing', (t) => {
    const root = fixture(t);
    writeFileSync(join(root, 'fake-receipt.json'), '{"id":"fake"}');
    const wf = makeWorkflow({ receipt: { id: 'fake', candidateSha: 'abc123', approved: true } });
    assert.equal(generateReleaseProvenance(wf, { root }), false);
    assert.ok(!existsSync(join(root, 'provenance', files[0])));
  });

  it('signs with an ephemeral key and leaves repository provenance clean', (t) => {
    const root = fixture(t);
    const dir = join(root, '.runtime', 'provenance');
    mkdirSync(dir, { recursive: true });
    // Only the disposable fixture gets a repository. No network operations.
    const git = (...args: string[]) => {
      const result = runSync(
        'git',
        ['--git-dir=' + join(root, '.git'), '--work-tree=' + root, ...args],
        { cwd: root, env: { GIT_INDEX_FILE: join(root, '.git', 'index') } },
      );
      assert.equal(result.status, 0, result.stderr);
      return result.stdout.trim();
    };
    git('init', '--quiet', '--template=');
    git('remote', 'add', 'origin', 'https://example.invalid/fixture.git');
    git('add', '--', 'package.json');
    const oid = git(
      '-c',
      'user.name=Fixture',
      '-c',
      'user.email=test@example.invalid',
      'commit-tree',
      git('write-tree'),
      '-m',
      'fixture',
    );
    writeFileSync(join(root, '.git', 'HEAD'), oid + '\n');
    const { privateKey: key, publicKey } = generateKeyPairSync('ed25519');
    const pub = join(dir, 'public-key.pem');
    writeFileSync(pub, publicKey.export({ format: 'pem', type: 'spki' }));
    writeFileSync(join(dir, 'private-key.pem'), key.export({ format: 'pem', type: 'pkcs8' }), {
      mode: 0o600,
    });
    assert.equal(generateReleaseProvenance(makeWorkflow({ receipt: null }), { root }), true);
    for (const name of files) assert.ok(readFileSync(join(root, 'provenance', name)).length > 0);
    const statement = readJsonOrThrow<InTotoStatement>(join(root, 'provenance', files[0]));
    assert.equal(statement.predicate.runDetails.builder.version?.['gentle-vanguard'], '0.0.36');
    assert.equal(
      statement.predicate.buildDefinition.resolvedDependencies[0]?.digest?.gitCommit,
      oid,
    );
    const verified = verifyEnvelope(
      readJsonOrThrow<DsseEnvelope>(join(root, 'provenance', files[1])),
      pub,
    );
    assert.equal(verified.valid, true, verified.errors.join(', '));
    assert.deepEqual(verified.statement, statement);
    const status = runSync('git', ['status', '--porcelain', '--', 'provenance/'], { cwd: ROOT });
    assert.equal(status.status, 0, status.stderr);
    assert.equal(status.stdout.trim(), '');
  });
});
