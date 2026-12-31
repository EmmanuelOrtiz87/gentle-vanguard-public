import { existsSync, lstatSync, mkdtempSync, readdirSync, realpathSync, statfsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runSync } from '../core/run-command.js';

type Git = (cwd: string, ...args: string[]) => string;
const privateOrigin = 'https://github.com/EmmanuelOrtiz87/gentle-vanguard.git';
const git: Git = (cwd, ...args) => {
  const result = runSync('git', args, {
    cwd,
    timeout: 120000,
    maxBuffer: 8 * 1024 ** 2,
    env: {
      GIT_TERMINAL_PROMPT: '0',
      GIT_ALLOW_PROTOCOL: 'https',
      GIT_LFS_SKIP_SMUDGE: '1',
      GIT_DIR: undefined,
      GIT_WORK_TREE: undefined,
      GIT_INDEX_FILE: undefined,
      GIT_OBJECT_DIRECTORY: undefined,
      GIT_ALTERNATE_OBJECT_DIRECTORIES: undefined,
    },
  });
  if (result.status !== 0)
    throw Error(
      'Git failed during ' +
        args[0] +
        ' (exit ' +
        result.status +
        '). Keep the workspace for inspection.',
    );
  return result.stdout.trim();
};
function scope(name: string) {
  if (!name || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(name) || name.includes('artex'))
    throw Error('Invalid or excluded app');
  return 'apps/' + name;
}
export function planApp(root: string, name: string, run: Git = git) {
  const path = scope(name);
  const ref = 'refs/remotes/origin/main';
  const sha = run(root, 'rev-parse', '--verify', ref + '^{commit}');
  if (!/^[a-f0-9]{40}$/.test(sha)) throw Error('Missing origin/main');
  const listing = run(root, 'ls-tree', '-r', '-l', sha, '--', path);
  if (!listing) throw Error('App not found in origin/main');
  const entries = listing.split('\n');
  let bytes = 0;
  for (const line of entries) {
    const m = /^100(?:644|755) blob [a-f0-9]{40}\s+(\d+)\t(.+)$/.exec(line);
    if (!m || !m[2].startsWith(path + '/')) throw Error('Unexpected path, link or submodule');
    bytes += Number(m[1]);
  }
  return {
    path,
    sha,
    tree: run(root, 'rev-parse', sha + ':' + path),
    files: entries.length,
    bytes,
  };
}
// No branch updates, publishing, dependency installation, app execution or cleanup.
export function openApp(
  root: string,
  name: string,
  run: Git = git,
  space: (path: string) => { bsize: number; bavail: number } = statfsSync,
) {
  const plan = planApp(root, name, run);
  const runtime = join(root, '.runtime');
  if (!lstatSync(runtime).isDirectory() || realpathSync.native(runtime) !== resolve(runtime))
    throw Error('Unsafe runtime');
  const disk = space(runtime);
  if (disk.bsize * disk.bavail < 100 * 1024 ** 3 + plan.bytes * 3 + 512 * 1024 ** 2)
    throw Error('Insufficient headroom for the pilot');
  const upstream = run(root, 'ls-remote', '--exit-code', privateOrigin, 'refs/heads/main').split(
    /\s/,
  )[0];
  if (upstream !== plan.sha) throw Error('Remote changed. Review origin/main first.');
  const work = mkdtempSync(join(runtime, 'gv-app-'));
  console.error('Isolated directory: ' + work);
  run(
    runtime,
    'clone',
    '--depth=1',
    '--single-branch',
    '--branch',
    'main',
    '--no-tags',
    '--no-checkout',
    '--filter=blob:none',
    privateOrigin,
    work,
  );
  if (
    run(work, 'rev-parse', 'HEAD') !== plan.sha ||
    run(work, 'remote', 'get-url', 'origin') !== privateOrigin ||
    run(work, 'config', '--get', 'remote.origin.partialclonefilter') !== 'blob:none'
  )
    throw Error('Unexpected clone');
  run(work, 'sparse-checkout', 'set', '--no-cone', '/' + plan.path + '/');
  run(work, 'checkout', '--detach', plan.sha);
  if (
    run(work, 'rev-parse', 'HEAD:' + plan.path) !== plan.tree ||
    !existsSync(join(work, plan.path)) ||
    readdirSync(work).some((p) => p !== '.git' && p !== 'apps') ||
    readdirSync(join(work, 'apps')).some((p) => p !== name) ||
    run(work, 'status', '--porcelain=v1', '--ignored', '--untracked-files=all')
  )
    throw Error('Inspect isolated checkout');
  return { ...plan, work };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [action, name] = process.argv.slice(2);
  if (action !== 'plan' && action !== 'open') throw Error('Use plan <app> or open <app>');
  console.log(JSON.stringify((action === 'plan' ? planApp : openApp)(process.cwd(), name)));
}
