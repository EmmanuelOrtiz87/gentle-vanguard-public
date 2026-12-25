import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { verifyWindowsEvidence } from '../../src/ops/verify-windows-evidence.js';

test('Windows promotion matches artifacts and requires independent complete reports', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'gv-windows-reports-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'assets'));
  mkdirSync(join(root, 'evidence'));
  const version = '4.11.4';
  const name = 'Gentle-Vanguard-Setup-4.11.4.exe';
  const url =
    'https://github.com/EmmanuelOrtiz87/gentle-vanguard-public/releases/download/v4.11.4/' + name;
  const digest = (data: string) => createHash('sha256').update(data).digest('hex');
  const hash = digest('test');
  const json = (file: string, value: unknown) =>
    writeFileSync(join(root, file + '.json'), JSON.stringify(value));
  const assets = ['test', hash + '  ' + name].map((data, index) => {
    const suffix = index ? '.sha256' : '';
    writeFileSync(join(root, 'assets', name + suffix), data);
    return {
      name: name + suffix,
      size: data.length,
      digest: 'sha256:' + digest(data),
      browser_download_url: url + suffix,
      state: 'uploaded',
    };
  });
  json('latest-version.proposed', { version, sha256: hash, download_url: url });
  const release = { tag_name: 'v' + version, draft: false, assets };
  json('evidence/release', release);
  const results = [
    'sha256-checksum',
    'isolated-windows-runner',
    'reject-occupied',
    'reject-junction',
    'reject-linked-parent',
    'silent-install',
    'payload-completeness',
    'installation-metadata',
    'no-secrets-in-payload',
    'bootstrap',
    'repair',
    'preserve-nexus-local-and-modified',
    'silent-uninstall',
  ].map((check) => ({ check, status: 'pass', detail: check === 'sha256-checksum' ? hash : '' }));
  const report = { success: true, installer: name, version, results, sandboxDir: 'runner-source' };
  const download = 'evidence/download-qualification';
  json('evidence/source-qualification', report);
  json(download, report);
  assert.throws(() => verifyWindowsEvidence(root), /distinct/);
  const published = { ...report, sandboxDir: 'runner-public' };
  json(download, published);
  assert.equal(verifyWindowsEvidence(root).sha256, hash);
  for (const change of [
    { success: false },
    { version: '4.11.3' },
    { results: results.slice(0, -2) },
    { results: [...results, results[0]] },
    { results: [{ ...results[0], detail: digest('other') }, ...results.slice(1)] },
    { results: [...results, { check: 'extra', status: 'skip' }] },
  ]) {
    json(download, { ...published, ...change });
    assert.throws(() => verifyWindowsEvidence(root), /download/);
  }
  json(download, published);
  json('evidence/release', { ...release, draft: true });
  assert.throws(() => verifyWindowsEvidence(root), /Release mismatch/);
  json('evidence/release', release);
  writeFileSync(join(root, 'assets', name), 'edit');
  assert.throws(() => verifyWindowsEvidence(root), /Asset mismatch/);
});
