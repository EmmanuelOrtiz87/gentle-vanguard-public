import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join, basename, resolve } from 'node:path';
import { runSync } from '../core/run-command.js';
import { readJsonOrThrow } from '../core/json-io.js';
import {
  PAYLOAD_ENTRIES,
  PUBLIC_DOC_DIRECTORIES,
  PUBLIC_VISUAL_ASSETS,
} from '../installer/payload.js';

/** Materialize only installer inputs from the reviewed commit, never the active index. */
export function prepareInstaller(root: string, sha: string, tree: string, version: string): string {
  if (!/^[a-f0-9]{40}$/.test(sha) || !/^\d+\.\d+\.\d+$/.test(version))
    throw Error('Invalid release identity');
  const base = resolve(root, '.runtime');
  mkdirSync(base, { recursive: true });
  const dir = mkdtempSync(join(base, 'nsis-'));
  const git = (args: string[], input?: string) => {
    const result = runSync('git', ['-c', 'core.autocrlf=false', ...args], {
      cwd: root,
      input,
      env: { GIT_INDEX_FILE: dir + '.index', GIT_LFS_SKIP_SMUDGE: '1' },
      timeout: 180000,
      maxBuffer: 16 * 1024 * 1024,
    });
    if (result.status !== 0 || result.error || result.signal)
      throw Error('Git installer snapshot failed: ' + result.stderr);
    return result.stdout;
  };
  if (git(['rev-parse', sha + '^{tree}']).trim() !== tree) throw Error('Unapproved installer tree');
  const inputs = [
    ...PAYLOAD_ENTRIES.map((e) => e.path).filter((p) => p !== 'docs'),
    ...PUBLIC_DOC_DIRECTORIES.map((p) => 'docs/' + p),
    ...PUBLIC_VISUAL_ASSETS,
    'docs/technical/STACK-DOCUMENTATION.md',
    'docs/REPOSITORY-PUBLICATION.md',
    'docs/EXAMPLES.md',
  ];
  const entries = git(['ls-tree', '-rz', sha, '--', ...inputs])
    .split('\0')
    .filter(Boolean)
    .map((line) => {
      const match = /^100(?:644|755) blob ([a-f0-9]{40})\t(.+)$/.exec(line);
      if (!match) throw Error('Unsupported installer input');
      return { oid: match[1], path: match[2] };
    });
  if (!entries.some((e) => e.path === 'src/cli/create-installer.ts'))
    throw Error('Missing installer builder');
  git(['read-tree', tree]);
  git(
    ['checkout-index', '--prefix=' + dir.replaceAll('\\', '/') + '/', '-z', '--stdin'],
    entries.map((e) => e.path + '\0').join(''),
  );
  const media = resolve(root, git(['rev-parse', '--git-common-dir']).trim(), 'lfs', 'objects');
  for (const entry of entries) {
    const data = readFileSync(join(dir, entry.path));
    const oid = createHash('sha1')
      .update('blob ' + data.length + '\0')
      .update(data)
      .digest('hex');
    if (oid !== entry.oid) throw Error('Unverified installer input: ' + entry.path);
    // Resolve pointers offline. Never trust files in the working checkout.
    if (data.subarray(0, 43).toString().startsWith('version https://git-lfs.github.com/spec/v1')) {
      const pointer =
        /^version https:\/\/git-lfs\.github\.com\/spec\/v1\noid sha256:([a-f0-9]{64})\nsize (\d+)\n?$/.exec(
          data.toString(),
        );
      if (!pointer) throw Error('Invalid LFS pointer: ' + entry.path);
      const [, id, size] = pointer;
      const object = readFileSync(join(media, id.slice(0, 2), id.slice(2, 4), id));
      if (
        object.length !== Number(size) ||
        createHash('sha256').update(object).digest('hex') !== id
      )
        throw Error('Unverified LFS object: ' + entry.path);
      writeFileSync(join(dir, entry.path), object);
    }
  }
  if (
    readJsonOrThrow<{ version: string }>(join(dir, 'package.json')).version !== version ||
    readFileSync(join(dir, 'VERSION'), 'utf8').trim() !== version
  )
    throw Error('Installer version mismatch');
  return dir;
}

export function verifyInstallerOutput(
  dir: string,
  version: string,
  status: number | null,
): string[] {
  if (status !== 0) throw Error('Installer build failed or interrupted');
  const dist = join(dir, 'dist');
  const exe = join(dist, 'Gentle-Vanguard-Setup-' + version + '.exe');
  const checksum = exe + '.sha256';
  if (!lstatSync(dist).isDirectory() || ![exe, checksum].every((p) => lstatSync(p).isFile()))
    throw Error('Invalid installer output');
  const bytes = readFileSync(exe);
  const digest = createHash('sha256').update(bytes).digest('hex');
  // Basic PE and NSIS format checks, independent of the sidecar and signing.
  const pe = bytes.length >= 64 ? bytes.readUInt32LE(60) : 0;
  if (
    bytes[0] !== 0x4d ||
    bytes[1] !== 0x5a ||
    pe < 64 ||
    pe + 24 > bytes.length ||
    bytes.readUInt32LE(pe) !== 0x4550 ||
    !bytes.includes('NullsoftInst', pe + 24) ||
    readFileSync(checksum, 'utf8').trim() !== digest + '  ' + basename(exe)
  )
    throw Error('Installer checksum or filename mismatch');
  return [exe, checksum];
}
