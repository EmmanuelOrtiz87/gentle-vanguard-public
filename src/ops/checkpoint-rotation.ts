import { createHash } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statfsSync,
  unlinkSync,
  rmdirSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { readJsonOrThrow } from '../core/json-io.js';
import { runNpxTsxSync } from '../core/run-command.js';
import { hasCheckpointManifest, type CheckpointManifest } from './checkpoint-manager.js';

const idPattern = /^ckpt-\d{17}-[a-f0-9]{8}$/;
const automatic = new Set(['pre-session-start', 'auto-session-start']);
const hash = (buf: Buffer) => createHash('sha256').update(buf).digest('hex');
function directory(path: string) {
  if (!lstatSync(path).isDirectory() || realpathSync.native(path) !== resolve(path))
    throw Error('Unsafe directory: ' + path);
  return path;
}
function file(path: string) {
  const s = lstatSync(path);
  if (!s.isFile() || s.nlink !== 1) throw Error('Unsafe file: ' + path);
  return s;
}
function metadata(root: string, id: string) {
  if (!idPattern.test(id)) throw Error('Invalid checkpoint ID');
  const path = join(directory(join(root, '.session', 'manifests')), id + '.json');
  file(path);
  if (!hasCheckpointManifest(root, id)) throw Error('Invalid manifest: ' + id);
  const m = readJsonOrThrow<CheckpointManifest>(path);
  if (!m.count || m.files.some((f) => /artex/i.test(f.path))) throw Error('Excluded checkpoint');
  return m;
}
export function rotation(root: string, cutoff: string) {
  const at = Date.parse(cutoff);
  if (!Number.isFinite(at) || at > Date.now() || !/(Z|[+-]\d\d:\d\d)$/.test(cutoff))
    throw Error('Expected past release timestamp with zone');
  const base = directory(join(root, '.session', 'checkpoints'));
  const entries = readdirSync(base, { withFileTypes: true });
  const valid: CheckpointManifest[] = [];
  const excluded: string[] = [];
  for (const entry of entries) {
    // Reservations and legacy directories without a manifest are expected. Keep them visible
    // in the plan without logging the same absolute path for every candidate revalidation.
    if (
      !entry.isDirectory() ||
      !idPattern.test(entry.name) ||
      !existsSync(join(root, '.session', 'manifests', entry.name + '.json'))
    ) {
      excluded.push(entry.name);
      continue;
    }
    try {
      valid.push(metadata(root, entry.name));
    } catch (error) {
      excluded.push(entry.name);
      console.warn(String(error));
    }
  }
  valid.sort(
    (a, b) =>
      Date.parse(b.createdAt) - Date.parse(a.createdAt) ||
      b.checkpointId.localeCompare(a.checkpointId),
  );
  const auto = valid.filter((x) => automatic.has(x.label ?? ''));
  const pinned = new Set([
    ...valid.slice(0, 5),
    ...auto.slice(0, 5),
    ...valid.filter((x) => Date.parse(x.createdAt) <= at).slice(0, 2),
    ...auto.filter((x) => Date.parse(x.createdAt) <= at).slice(0, 2),
  ]);
  const selected = auto.filter((x) => !pinned.has(x) && Date.parse(x.createdAt) <= at);
  const unique = new Map<string, number>();
  for (const m of selected) for (const f of m.files) unique.set(f.sha256, f.size);
  return {
    excluded,
    pinned: [...pinned].map((m) => m.checkpointId),
    candidates: selected.map((m) => m.checkpointId),
    logical: selected.reduce((n, m) => n + m.totalSize, 0),
    distinct: [...unique.values()].reduce((n, v) => n + v, 0),
  };
}
function paths(m: CheckpointManifest) {
  const seen = new Set<string>();
  return m.files.map((f) => {
    const parts = f.path.split(/[\\/]/);
    const key = parts.join(sep).toLowerCase();
    if (
      parts.some(
        (p) =>
          !p ||
          /[<>:"|?*\x00-\x1f]|[. ]$/.test(p) ||
          /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(p),
      ) ||
      seen.has(key) ||
      !/^[a-f0-9]{64}$/.test(f.sha256)
    )
      throw Error('Unsafe or duplicate path');
    seen.add(key);
    return { ...f, parts };
  });
}
function archiveBase(root: string, create = false) {
  let dir = directory(join(root, '.session'));
  for (const part of ['snapshots', 'checkpoint-content-v1']) {
    dir = join(dir, part);
    if (create && !existsSync(dir)) mkdirSync(dir, { mode: 0o700 });
    directory(dir);
  }
  return dir;
}
function verified(path: string, digest: string, size: number) {
  if (file(path).size !== size) throw Error('Size mismatch: ' + path);
  const data = readFileSync(path);
  if (hash(data) !== digest) throw Error('Digest mismatch: ' + path);
  return data;
}
// Copy only. No automatic deletion or modification of the source.
export function capture(root: string, id: string) {
  const m = metadata(root, id);
  if (!automatic.has(m.label ?? '')) throw Error('Manual checkpoint');
  const source = directory(join(root, '.session', 'checkpoints', id));
  const archive = archiveBase(root, true);
  const expected = new Map(paths(m).map((f) => [f.parts.join(sep), f]));
  const seen = new Set<string>();
  function walk(folder: string, relative: string) {
    for (const e of readdirSync(folder, { withFileTypes: true })) {
      const path = join(folder, e.name),
        key = join(relative, e.name);
      if (e.isDirectory()) {
        walk(directory(path), key);
        continue;
      }
      const f = expected.get(key);
      if (!f || !e.isFile()) throw Error('Unexpected entry: ' + key);
      const data = verified(path, f.sha256, f.size);
      const blob = join(archive, f.sha256);
      if (!existsSync(blob)) {
        const s = statfsSync(archive);
        if (s.bavail * s.bsize - data.length < 12 * 1024 ** 3)
          throw Error('Insufficient archive space');
        writeFileSync(blob, data, { flag: 'wx', mode: 0o600 });
      }
      if (!seen.has(f.sha256)) verified(blob, f.sha256, f.size);
      seen.add(f.sha256);
      expected.delete(key);
    }
  }
  walk(source, '');
  if (expected.size) throw Error('Missing files');
  const index = join(archive, id + '.json');
  const bytes = readFileSync(join(root, '.session', 'manifests', id + '.json'));
  if (JSON.stringify(JSON.parse(bytes.toString())) !== JSON.stringify(m))
    throw Error('Manifest changed');
  if (!existsSync(index)) writeFileSync(index, bytes, { flag: 'wx', mode: 0o600 });
  verified(index, hash(bytes), bytes.length);
  return { id, count: m.count, indexHash: hash(bytes) };
}
export function recover(root: string, id: string, digest: string) {
  if (!idPattern.test(id)) throw Error('Invalid checkpoint ID');
  const archive = archiveBase(root);
  const index = join(archive, id + '.json');
  file(index);
  const data = readFileSync(index);
  if (hash(data) !== digest.toLowerCase()) throw Error('Wrong manifest digest');
  const m = JSON.parse(data.toString()) as CheckpointManifest;
  if (m.checkpointId !== id || !m.count || m.count !== m.files.length)
    throw Error('Manifest mismatch');
  const list = paths(m);
  const target = join(archive, 'restore-' + id);
  mkdirSync(target, { mode: 0o700 });
  for (const f of list) {
    const buf = verified(join(archive, f.sha256), f.sha256, f.size);
    const parent = join(target, ...f.parts.slice(0, -1));
    mkdirSync(parent, { recursive: true });
    directory(parent);
    const dest = join(target, ...f.parts);
    writeFileSync(dest, buf, { flag: 'wx', mode: 0o600 });
    verified(dest, f.sha256, f.size);
  }
  return target;
}

// Explicit per-index approval. Never recurse through a directory during deletion.
// The caller must run guard:snapshot and review the plan before invoking this function.
export function retireVerified(
  root: string,
  cutoff: string,
  id: string,
  indexHash: string,
  drill = false,
) {
  if (!idPattern.test(id) || !/^[a-f0-9]{64}$/i.test(indexHash)) throw Error('Invalid receipt');
  const archive = archiveBase(root);
  const index = join(archive, id + '.json');
  file(index);
  const raw = readFileSync(index);
  if (hash(raw) !== indexHash.toLowerCase()) throw Error('Archive changed');
  const m = JSON.parse(raw.toString()) as CheckpointManifest;
  if (
    m.checkpointId !== id ||
    !m.count ||
    m.files.length !== m.count ||
    !automatic.has(m.label ?? '')
  )
    throw Error('Invalid receipt');
  const manifest = join(directory(join(root, '.session', 'manifests')), id + '.json');
  if (!drill) {
    if (!rotation(root, cutoff).candidates.includes(id)) throw Error('Protected checkpoint');
    verified(manifest, hash(raw), raw.length);
  }
  const target = directory(
    drill ? join(archive, 'restore-' + id) : join(root, '.session', 'checkpoints', id),
  );
  const expected = new Map(paths(m).map((f) => [f.parts.join(sep), f]));
  const checked = new Set<string>();
  const files: { path: string; ino: number; ctimeMs: number; size: number }[] = [];
  const folders: string[] = [];
  function inspect(folder: string, relative: string) {
    for (const e of readdirSync(folder, { withFileTypes: true })) {
      const path = join(folder, e.name),
        key = join(relative, e.name);
      if (e.isDirectory()) {
        inspect(directory(path), key);
        continue;
      }
      const f = expected.get(key);
      if (!f || !e.isFile()) throw Error('Unexpected entry: ' + key);
      const { ino, ctimeMs, size } = file(path);
      verified(path, f.sha256, f.size);
      if (!checked.has(f.sha256)) {
        verified(join(archive, f.sha256), f.sha256, f.size);
        checked.add(f.sha256);
      }
      files.push({ path, ino, ctimeMs, size });
      expected.delete(key);
    }
    folders.push(folder);
  }
  inspect(target, '');
  if (expected.size) throw Error('Missing files');
  verified(index, hash(raw), raw.length);
  if (!drill) verified(manifest, hash(raw), raw.length);
  for (const f of files) {
    const s = file(f.path);
    if (
      s.ino !== f.ino ||
      s.ctimeMs !== f.ctimeMs ||
      s.size !== f.size ||
      !realpathSync.native(f.path).startsWith(target + sep)
    )
      throw Error('Changed source');
    unlinkSync(f.path);
  }
  for (const folder of folders) rmdirSync(directory(folder));
  if (!drill) {
    verified(manifest, hash(raw), raw.length);
    unlinkSync(manifest);
  }
  return { id, indexHash, drill, count: files.length };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [action, argument, digest] = process.argv.slice(2);
  const root = process.cwd();
  if (action === 'plan') console.log(JSON.stringify(rotation(root, argument)));
  else if (action === 'capture') {
    const plan = rotation(root, argument);
    for (const id of plan.candidates) console.log(JSON.stringify(capture(root, id)));
  } else if (action === 'recover') console.log(recover(root, argument, digest));
  else if (action === 'retire' && process.argv.length === 7 && process.argv[6] === '--confirmed') {
    const [id, indexHash] = digest.split('@');
    if (
      !idPattern.test(id) ||
      !/^[a-f0-9]{64}$/i.test(indexHash) ||
      !rotation(root, argument).candidates.includes(id)
    )
      throw Error('Review the plan and provide one receipt');
    const snapshot = runNpxTsxSync('src/ops/untracked-snapshot.ts', [], {
      cwd: root,
      timeout: 120000,
    });
    if (snapshot.status !== 0) throw Error('Snapshot failed');
    console.log(JSON.stringify(retireVerified(root, argument, id, indexHash)));
  } else
    throw Error(
      'Use plan <ISO date>, capture <ISO date>, recover <id> <index SHA-256> or retire <ISO date> <id>@<index SHA-256> --confirmed',
    );
}
