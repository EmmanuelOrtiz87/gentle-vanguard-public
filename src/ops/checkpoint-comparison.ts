/** Read-only content inventory. Never infer deletion authority or reconstruct manifests. */
import { createHash } from 'node:crypto';
import { createReadStream, lstatSync, readdirSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { readJsonOrThrow } from '../core/json-io.js';
import { hasCheckpointManifest, type CheckpointManifest } from './checkpoint-manager.js';

function directory(path: string) {
  if (!lstatSync(path).isDirectory()) throw Error('Expected a physical directory: ' + path);
  return path;
}

async function digest(path: string) {
  const before = lstatSync(path);
  if (!before.isFile()) throw Error('Not a regular file: ' + path);
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  const after = lstatSync(path);
  if (before.ino !== after.ino || before.size !== after.size || before.ctimeMs !== after.ctimeMs)
    throw Error('Changed during scan: ' + path);
  return { size: before.size, sha256: hash.digest('hex') };
}

function* files(dir: string): Generator<string> {
  for (const entry of readdirSync(directory(dir), { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* files(path);
    else yield path;
  }
}

export async function compareCheckpoints(root: string) {
  const base = directory(resolve(root, '.session'));
  const store = directory(join(base, 'checkpoints'));
  const manifests = directory(join(base, 'manifests'));
  const known = new Map<string, string>();
  const references: string[] = [];
  const pending: string[] = [];
  for (const id of readdirSync(store).sort().reverse()) {
    if (!id.startsWith('ckpt-')) continue;
    const dir = directory(join(store, id));
    const receipt = join(manifests, id + '.json');
    const stat = lstatSync(receipt, { throwIfNoEntry: false });
    if (!stat) {
      pending.push(id);
      continue;
    }
    if (!stat.isFile() || !hasCheckpointManifest(root, id)) throw Error('Invalid manifest: ' + id);
    const expected = new Map(
      readJsonOrThrow<CheckpointManifest>(receipt).files.map((f) => [f.path, f]),
    );
    for (const path of files(dir)) {
      const name = relative(dir, path);
      const file = expected.get(name);
      if (!file) throw Error('Unexpected path: ' + path);
      const actual = await digest(path);
      if (file.size !== actual.size || file.sha256.toLowerCase() !== actual.sha256)
        throw Error('Mismatch: ' + path);
      if (!known.has(actual.sha256)) known.set(actual.sha256, id + '/' + name);
      expected.delete(name);
    }
    if (expected.size) throw Error('Incomplete checkpoint: ' + id);
    references.push(id);
  }
  if (!known.size) throw Error('No verified reference');
  const unmatched = new Map<string, number>();
  const folders = [];
  for (const id of pending) {
    const entries = [];
    const dir = join(store, id);
    for (const path of files(dir)) {
      const data = await digest(path);
      const match = known.get(data.sha256) ?? null;
      if (!match) unmatched.set(data.sha256, data.size);
      entries.push({ path: relative(dir, path), ...data, match });
    }
    folders.push({ id, entries });
  }
  return {
    references,
    folders,
    distinctUnmatched: unmatched.size,
    unmatchedBytes: [...unmatched.values()].reduce((a, b) => a + b, 0),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const report = await compareCheckpoints(process.cwd());
  console.log(JSON.stringify(report));
}
