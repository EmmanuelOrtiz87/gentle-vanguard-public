/** Offline rehearsal only. No remote operation or publication approval. */
import { createHash, randomUUID } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runSync } from '../core/run-command.js';
import { readJsonOrThrow } from '../core/json-io.js';

const product = 'EmmanuelOrtiz87/gentle-vanguard-public';
const site = 'gentlevanguard/gentlevanguard.github.io';
const hash = (value: Buffer | string) => createHash('sha256').update(value).digest('hex');
const hex = /^[0-9a-f]{64}$/;
type Files = [string, string][];
interface Request {
  source: string;
  sha: string;
  target: string;
  artifact: string;
  vault: string;
}
interface DistributionReceipt {
  target: string;
  sha: string;
  version: string;
  tree: string;
  files: Files;
}
function git(cwd: string, args: string[], index?: string) {
  const result = runSync('git', args, {
    cwd,
    timeout: 180000,
    maxBuffer: 16 * 1024 * 1024,
    env: {
      GIT_DIR: undefined,
      GIT_WORK_TREE: undefined,
      GIT_INDEX_FILE: index,
      GIT_TERMINAL_PROMPT: '0',
    },
  });
  if (result.status !== 0 || result.error || result.signal)
    throw Error('Local Git verification failed: ' + result.stderr);
  return result.stdout.trimEnd();
}
function versionAt(source: string, sha: string) {
  const origin = git(source, ['remote', 'get-url', 'origin']);
  const local = resolve(import.meta.dirname, '../..');
  const remote =
    origin === local || resolve(source, origin) === local
      ? git(local, ['remote', 'get-url', 'origin'])
      : origin;
  if (
    !/^(?:https:\/\/github\.com\/|git@github\.com:)EmmanuelOrtiz87\/gentle-vanguard(?:\.git)?$/i.test(
      remote,
    )
  )
    throw Error('Unexpected source repository');
  if (
    !/^[a-f0-9]{40}$/.test(sha) ||
    git(source, ['rev-parse', 'HEAD']) !== sha ||
    git(source, ['status', '--porcelain', '--untracked-files=all'])
  )
    throw Error('Expected clean source at requested commit');
  const version = git(source, ['show', sha + ':VERSION']);
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw Error('Invalid source version');
  return version;
}
function safePath(path: string) {
  if (
    path
      .split('/')
      .some((s) => !s || s === '.' || s === '..' || /^\.git$/i.test(s) || /[\\:\r\n]|[. ]$/.test(s))
  )
    throw Error('Unsafe distribution path');
}
function inventory(root: string): Files {
  const files: Files = [];
  function visit(path: string) {
    const full = join(root, path);
    const stat = lstatSync(full);
    if (stat.isDirectory()) {
      for (const name of readdirSync(full)) {
        const next = path ? path + '/' + name : name;
        safePath(next);
        visit(next);
      }
    } else if (stat.isFile() && path) files.push([path, hash(readFileSync(full))]);
    else throw Error('Unexpected link or special file');
  }
  visit('');
  return files.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}
function validate(root: string, target: string, version: string, files: Files) {
  const paths = new Map(files);
  if (target === site) {
    if (
      !paths.has('index.html') ||
      !paths.has('academy/index.html') ||
      paths.has('package.json') ||
      paths.has('Gentle-Vanguard.exe')
    )
      throw Error('Unexpected website layout');
  } else if (target === product) {
    const exe = 'Gentle-Vanguard.exe';
    if (
      !paths.has(exe) ||
      readFileSync(join(root, 'VERSION'), 'utf8').trim() !== version ||
      readJsonOrThrow<{ version: string }>(join(root, 'package.json')).version !== version ||
      readFileSync(join(root, exe + '.sha256'), 'utf8').trim() !== paths.get(exe) + '  ' + exe
    )
      throw Error('Distribution version or checksum mismatch');
  } else throw Error('Unexpected repository');
}
// Keep a Git index separate from both source and destination. Raw hashes also cover EOL changes.
function stage(vault: string, root: string, files: Files) {
  const repo = resolve(vault, 'index.git');
  if (!existsSync(repo)) git(vault, ['init', '--bare', repo]);
  const index = join(repo, 'index-' + randomUUID());
  const run = (...args: string[]) =>
    git(
      root,
      ['--git-dir=' + repo, '--work-tree=' + resolve(root), '-c', 'core.autocrlf=false', ...args],
      index,
    );
  if (!lstatSync(repo).isDirectory() || run('remote'))
    throw Error('Index repository must be offline');
  try {
    run('add', '-f', '--all', '--', '.');
    const tree = run('write-tree');
    const names = run('ls-tree', '-rz', '--name-only', tree).split('\0').filter(Boolean).sort();
    if (JSON.stringify(names) !== JSON.stringify(files.map(([path]) => path)))
      throw Error('Index paths differ');
    return tree;
  } finally {
    if (existsSync(index)) unlinkSync(index);
  }
}
function object(vault: string, digest: string) {
  if (!hex.test(digest)) throw Error('Invalid object identifier');
  const file = join(vault, 'objects', digest);
  if (!lstatSync(file).isFile()) throw Error('Invalid object type');
  const bytes = readFileSync(file);
  if (hash(bytes) !== digest) throw Error('Object digest mismatch');
  return bytes;
}
function readReceipt(vault: string, id: string, target: string) {
  if (!hex.test(id) || ![site, product].includes(target)) throw Error('Invalid recovery request');
  const receipt = readJsonOrThrow<DistributionReceipt>(join(vault, id + '.json'));
  if (hash(JSON.stringify(receipt)) !== id || receipt.target !== target)
    throw Error('Receipt mismatch');
  for (const [path, digest] of receipt.files) {
    safePath(path);
    object(vault, digest);
  }
  return receipt;
}
export function captureDistribution({ source, sha, target, artifact, vault }: Request) {
  const version = versionAt(source, sha);
  const files = inventory(artifact);
  validate(artifact, target, version, files);
  mkdirSync(vault, { recursive: true });
  const base = realpathSync(vault),
    origin = realpathSync(artifact);
  if (base === origin || base.startsWith(origin + sep) || origin.startsWith(base + sep))
    throw Error('Overlapping vault and export');
  const tree = stage(base, artifact, files);
  const receipt = { target, sha, version, tree, files };
  const raw = JSON.stringify(receipt),
    id = hash(raw);
  mkdirSync(join(base, 'objects'), { recursive: true });
  if (!lstatSync(join(base, 'objects')).isDirectory()) throw Error('Unexpected object directory');
  for (const [path, digest] of files) {
    const file = join(base, 'objects', digest);
    if (!existsSync(file)) {
      const bytes = readFileSync(join(artifact, path));
      if (hash(bytes) !== digest) throw Error('Export changed during capture');
      writeFileSync(file, bytes, { flag: 'wx' });
    }
  }
  if (
    JSON.stringify(inventory(artifact)) !== JSON.stringify(files) ||
    versionAt(source, sha) !== version
  )
    throw Error('Changed capture inputs');
  const file = join(base, id + '.json');
  if (!existsSync(file)) writeFileSync(file, raw, { flag: 'wx' });
  return { id, ...readReceipt(base, id, target) };
}
export function restoreDistribution(
  vault: string,
  id: string,
  target: string,
  destination: string,
) {
  const base = realpathSync(vault);
  const receipt = readReceipt(base, id, target);
  if (resolve(destination).startsWith(base + sep)) throw Error('Restore outside the vault');
  mkdirSync(destination);
  for (const [path, digest] of receipt.files) {
    const full = join(destination, path);
    mkdirSync(resolve(full, '..'), { recursive: true });
    writeFileSync(full, object(base, digest), { flag: 'wx' });
  }
  const files = inventory(destination);
  validate(destination, target, receipt.version, files);
  if (
    JSON.stringify(files) !== JSON.stringify(receipt.files) ||
    stage(base, destination, files) !== receipt.tree
  )
    throw Error('Restored distribution differs');
  return { id, ...receipt };
}
/** Compare two independent exports, then materialize both generations without swapping a live tree. */
export function rehearseDistribution(
  request: Request,
  repeat: string,
  previous: string,
  output: string,
) {
  const { target, vault, artifact } = request;
  if (realpathSync(artifact) === realpathSync(repeat)) throw Error('Use separate exports');
  if (existsSync(output)) throw Error('Expected new rehearsal directory');
  const current = captureDistribution(request);
  const again = captureDistribution({ ...request, artifact: repeat });
  if (current.id !== again.id) throw Error('Second export differs');
  if (previous === current.id) throw Error('Expected a distinct previous receipt');
  const prior = readReceipt(vault, previous, target);
  if (JSON.stringify(prior.files) === JSON.stringify(current.files))
    throw Error('Expected different prior content');
  mkdirSync(output);
  restoreDistribution(vault, current.id, target, join(output, 'current'));
  restoreDistribution(vault, previous, target, join(output, 'previous'));
  return { ...current, previous, previousTree: prior.tree };
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [action, vault, target, path, ref, source, repeat, previous, output] =
    process.argv.slice(2);
  if (
    !vault ||
    !target ||
    !path ||
    !ref ||
    !(
      (action === 'capture' && source && !repeat) ||
      (action === 'restore' && !source) ||
      (action === 'rehearse' &&
        source &&
        repeat &&
        previous &&
        output &&
        process.argv.length === 11)
    )
  )
    throw Error(
      'Expected capture VAULT TARGET EXPORT SHA SOURCE, restore VAULT TARGET NEW_DIRECTORY ID or rehearse VAULT TARGET EXPORT SHA SOURCE REPEAT PREVIOUS_ID NEW_DIRECTORY',
    );
  const request = { source, sha: ref, vault, target, artifact: path };
  const { files, ...summary } =
    action === 'rehearse'
      ? rehearseDistribution(request, repeat, previous, output)
      : action === 'capture'
        ? captureDistribution(request)
        : restoreDistribution(vault, ref, target, path);
  console.log(JSON.stringify({ ...summary, files: files.length }));
}
