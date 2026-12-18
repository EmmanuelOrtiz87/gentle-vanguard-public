import { existsSync } from 'node:fs';
import { version } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isIsolatedWindowsRunner, sha256 } from './verify-installer.js';

// GitHub release asset digests, pinned to the R26 upgrade pair.
const releases = [
  [
    '4.8.2',
    '.runtime/r26-baseline',
    'de4e0ef60311cce41743b4231565a47e95f9fc9cde1e3ed73a55aac4de81315e',
  ],
  ['4.9.0', 'dist', '465d1d1a3d2af9adf2ab7c710dca8baaf5fe7e93046790b1e1c4219f9528d790'],
] as const;

export function inspectAsset(path: string, digest: string, hash = sha256) {
  try {
    return hash(path) === digest ? 'match' : 'mismatch';
  } catch (error) {
    return (error as NodeJS.ErrnoException)?.code === 'ENOENT' ? 'missing' : 'unreadable';
  }
}

export function inspectWindows(
  platform: string,
  edition: string,
  env: NodeJS.ProcessEnv,
  exists = existsSync,
) {
  const sandbox =
    platform !== 'win32'
      ? 'not-windows'
      : /\bHome\b/i.test(edition)
        ? 'unsupported-home'
        : env.SystemRoot && exists(join(env.SystemRoot, 'System32', 'WindowsSandbox.exe'))
          ? 'binary-present'
          : 'not-detected';
  return { sandbox, isolatedRunner: isIsolatedWindowsRunner(platform, env) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const host = inspectWindows(process.platform, version(), process.env);
  const assets = releases.map(([release, dir, digest]) => {
    const path = join(dir, `Gentle-Vanguard-Setup-${release}.exe`);
    return { release, path, integrity: inspectAsset(path, digest) };
  });
  console.log(JSON.stringify({ ...host, assets, installation: 'not-run' }, null, 2));
  if (!host.isolatedRunner || assets.some((asset) => asset.integrity !== 'match'))
    process.exitCode = 2;
}
