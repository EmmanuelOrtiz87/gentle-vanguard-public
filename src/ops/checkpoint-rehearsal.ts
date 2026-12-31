/** Independent temporary checkout per rehearsal. No live restore target. */
import { createHash } from 'node:crypto';
import {
  constants,
  copyFileSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statfsSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { readJsonOrThrow } from '../core/json-io.js';
import {
  hasCheckpointManifest,
  restoreCheckpoint,
  type CheckpointManifest,
} from './checkpoint-manager.js';
import { points, regularDir } from './checkpoint-rehearsal-inventory.js';

function key(path: string) {
  const parts = path.split(/[\\/]/);
  if (
    parts.some(
      (p) =>
        !p ||
        /\.\d+\.restore\.tmp$/i.test(p) ||
        /[<>:"|?*~\x00-\x1f]|[ .]$|^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)|^(?:checkpoints|manifests|artex-report)$/i.test(
          p,
        ),
    )
  )
    throw Error('Unexpected path');
  return parts.join(sep).toLowerCase();
}
function single(path: string) {
  const s = lstatSync(path);
  if (!s.isFile() || s.nlink !== 1) throw Error('Expected standalone file');
}

function rehearse(root: string, id: string) {
  regularDir(tmpdir());
  const lab = mkdtempSync(join(tmpdir(), 'gv-d7-'));
  try {
    const manifest = join(root, '.session', 'manifests', id + '.json');
    single(manifest);
    const session = join(lab, '.session');
    mkdirSync(join(session, 'manifests'), { recursive: true });
    const snapshot = join(session, 'manifests', id + '.json');
    copyFileSync(manifest, snapshot, constants.COPYFILE_EXCL);
    if (!hasCheckpointManifest(lab, id)) throw Error('Invalid manifest');
    const m = readJsonOrThrow<CheckpointManifest>(snapshot);
    const disk = statfsSync(lab);
    if (!m.count || disk.bavail * disk.bsize < 8 * 1024 ** 3 + 3 * m.totalSize)
      throw Error('Empty or insufficient space');
    const names = new Set(m.files.map((f) => key(f.path)));
    if (names.size !== m.count) throw Error('Ambiguous paths');
    // A consistent manifest can still omit a file. Check the reverse direction too.
    const tree = join(root, '.session', 'checkpoints', id);
    const pending = [''];
    let scanned = 0;
    while (pending.length) {
      const parent = pending.pop()!;
      const directory = join(tree, parent);
      regularDir(directory);
      for (const entry of readdirSync(directory, { withFileTypes: true })) {
        if (++scanned > 450000) throw Error('Exceeded budget');
        const relative = join(parent, entry.name);
        const name = key(relative);
        if (entry.isDirectory()) pending.push(relative);
        else if (!entry.isFile() || !names.delete(name)) throw Error('Undeclared checkpoint entry');
      }
    }
    if (names.size) throw Error('Missing checkpoint files');
    const folders = new Set<string>();
    for (const f of m.files) {
      const src = join(root, '.session', 'checkpoints', id, f.path);
      const dest = join(session, 'checkpoints', id, f.path);
      if (!folders.has(dirname(src))) {
        regularDir(dirname(src));
        mkdirSync(dirname(dest), { recursive: true });
        folders.add(dirname(src));
      }
      single(src);
      copyFileSync(src, dest, constants.COPYFILE_EXCL);
    }
    // Native restore calls verifyCheckpoint before materializing the first file.
    const result = restoreCheckpoint(lab, id);
    if (result.status !== 'INTACT' || result.restored !== m.count || result.valid !== m.count)
      throw Error('Invalid restore');
    for (const f of m.files) {
      const data = readFileSync(join(session, f.path));
      if (data.length !== f.size || createHash('sha256').update(data).digest('hex') !== f.sha256)
        throw Error('Digest mismatch');
    }
    return {
      id,
      createdAt: m.createdAt,
      bytes: m.totalSize,
      verified: result.valid,
      restored: result.restored,
      matched: m.count,
    };
  } finally {
    rmSync(lab, { recursive: true, force: true, maxRetries: 3 });
  }
}

export function rehearseEndpoints(root: string) {
  const { eligible } = points(root);
  if (eligible.length < 2) throw Error('Need two distinct checkpoints');
  return [rehearse(root, eligible[0]), rehearse(root, eligible[eligible.length - 1])];
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv.length !== 2) throw Error('No arguments');
    regularDir(join(process.cwd(), '.git'));
    console.log(JSON.stringify(rehearseEndpoints(process.cwd())));
  } catch {
    console.error('Checkpoint rehearsal incomplete');
    process.exitCode = 2;
  }
}
