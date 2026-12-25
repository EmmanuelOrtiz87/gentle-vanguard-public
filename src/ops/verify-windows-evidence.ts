/** Read-only comparison of the unchanged Windows build and the public download. */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join, win32 } from 'node:path';
import { pathToFileURL } from 'node:url';
import { readJsonOrThrow } from '../core/json-io.js';
import { evaluateInstallerAssets, parseSha256File } from '../release/installer-release-contract.js';

const checks = [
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
];

interface Report {
  version: string;
  installer: string;
  sandboxDir: string;
  success: boolean;
  results: { check: string; status: string; detail?: string }[];
}

interface Release {
  tag_name: string;
  draft: boolean;
  assets: {
    name: string;
    digest: string;
    browser_download_url: string;
    state: string;
    size: number;
  }[];
}

/** Compare the reports obtained independently from the two Windows jobs. */
export function verifyWindowsEvidence(dir: string) {
  const manifest = readJsonOrThrow<{ version: string; sha256: string; download_url: string }>(
    join(dir, 'latest-version.proposed.json'),
  );
  const { version, sha256 } = manifest;
  if (!/^\d+\.\d+\.\d+$/.test(version) || !/^[a-f0-9]{64}$/.test(sha256))
    throw Error('Invalid manifest');
  const name = 'Gentle-Vanguard-Setup-' + version + '.exe';
  const url =
    'https://github.com/EmmanuelOrtiz87/gentle-vanguard-public/releases/download/v' +
    version +
    '/' +
    name;
  const release = readJsonOrThrow<Release>(join(dir, 'evidence', 'release.json'));
  const contract = evaluateInstallerAssets(release.assets);
  if (
    release.draft !== false ||
    release.tag_name !== 'v' + version ||
    manifest.download_url !== url ||
    contract.verdict !== 'ok' ||
    contract.setup?.name !== name
  )
    throw Error('Release mismatch');

  for (const file of [name, name + '.sha256']) {
    const assets = release.assets.filter((asset) => asset.name === file);
    const data = readFileSync(join(dir, 'assets', file));
    const digest = createHash('sha256').update(data).digest('hex');
    if (
      assets.length !== 1 ||
      assets[0].state !== 'uploaded' ||
      assets[0].size !== data.length ||
      assets[0].browser_download_url !== (file === name ? url : url + '.sha256') ||
      assets[0].digest !== 'sha256:' + digest
    )
      throw Error('Asset mismatch: ' + file);
    if (file === name) {
      if (digest !== sha256) throw Error('Installer mismatch');
    } else {
      const content = data.toString('utf8').trim();
      if (parseSha256File(content) !== sha256 || content.split(/\s+/).slice(1).join(' ') !== name)
        throw Error('Sidecar mismatch');
    }
  }

  const sandboxes = new Set<string>();
  for (const role of ['source', 'download']) {
    const report = readJsonOrThrow<Report>(join(dir, 'evidence', role + '-qualification.json'));
    if (
      report.success !== true ||
      report.version !== version ||
      win32.basename(report.installer) !== name ||
      !Array.isArray(report.results) ||
      report.results.some((result) => result.status !== 'pass')
    )
      throw Error(role + ': invalid qualification');
    if (
      typeof report.sandboxDir !== 'string' ||
      !report.sandboxDir.trim() ||
      sandboxes.has(report.sandboxDir)
    )
      throw Error('Expected distinct Windows sandboxes');
    sandboxes.add(report.sandboxDir);
    for (const check of checks) {
      const matches = report.results.filter((result) => result.check === check);
      if (matches.length !== 1 || (check === 'sha256-checksum' && matches[0].detail !== sha256))
        throw Error(role + ': ' + check);
    }
  }
  return { version, sha256, url, requiredChecksPerReport: checks.length };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  if (!process.argv[2]) throw Error('Expected evidence directory');
  console.log(JSON.stringify(verifyWindowsEvidence(process.argv[2]), null, 2));
}
