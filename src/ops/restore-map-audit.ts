/** Verify a partial recovery against its preserved manifest without restoring live files. */
import { createHash } from 'node:crypto';
import { createReadStream, lstatSync, realpathSync, statSync } from 'node:fs';
import { join, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import { readJsonOrThrow } from '../core/json-io.js';

const amount = z.number().int().safe().nonnegative();
const id = z.string().regex(/^ckpt-\d{17}-[a-f0-9]{8}$/);
const row = z.object({
  path: z.string(),
  size: amount,
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
});
const original = z.object({
  checkpointId: id,
  count: amount,
  totalSize: amount,
  files: z.array(row),
});
const recovery = z.object({
  id,
  verified: z.array(row.extend({ source: z.string() })),
  missing: z.array(row),
});

function parts(value: string) {
  const tokens = value.split(/[\\/]/);
  if (tokens.some((t) => !t || /[:\0]|[. ]$/.test(t))) throw Error('Invalid relative path');
  return tokens;
}
function key(path: string) {
  return parts(path).join('/').toLowerCase();
}

async function digest(file: string, size: number) {
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (!stat?.isFile() || stat.size !== size || realpathSync(file) !== file) return null;
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

export async function auditRestoreMap(root: string, manifest: unknown, input: unknown) {
  const m = original.parse(manifest),
    map = recovery.parse(input);
  const pending = new Map(m.files.map((r) => [key(r.path), r]));
  if (
    m.checkpointId !== map.id ||
    m.count !== m.files.length ||
    pending.size !== m.count ||
    m.totalSize !== m.files.reduce((sum, r) => sum + r.size, 0)
  )
    throw Error('Inconsistent manifest');
  for (const entry of [...map.missing, ...map.verified]) {
    const name = key(entry.path);
    const expected = pending.get(name);
    if (
      !expected ||
      expected.path !== entry.path ||
      expected.size !== entry.size ||
      expected.sha256 !== entry.sha256
    )
      throw Error('Duplicate or inconsistent recovery entry');
    pending.delete(name);
  }
  if (pending.size) throw Error('Incomplete accounting');
  const base = realpathSync(root);
  const cache = new Map<string, { size: number; hash: string | null }>();
  const invalid: number[] = [];
  let bytes = 0;
  for (const [index, entry] of map.verified.entries()) {
    const path = join(base, ...parts(entry.source));
    if (!path.startsWith(join(base, '.session') + sep)) throw Error('Source outside session');
    let result = cache.get(path);
    if (!result) {
      result = { size: entry.size, hash: await digest(path, entry.size) };
      cache.set(path, result);
    }
    if (result.size !== entry.size || result.hash !== entry.sha256) invalid.push(index);
    else bytes += entry.size;
  }
  return {
    checkpointId: m.checkpointId,
    total: m.count,
    verified: map.verified.length - invalid.length,
    bytes,
    sources: cache.size,
    missing: map.missing.length,
    invalid,
  };
}
/** Distinct names can address the same file through hard links. */
export async function compareRestoreMaps(
  root: string,
  manifest: unknown,
  first: unknown,
  second: unknown,
) {
  const primary = await auditRestoreMap(root, manifest, first);
  const alternate = await auditRestoreMap(root, manifest, second);
  if (primary.invalid.length || alternate.invalid.length) throw Error('Invalid recovery sources');
  function identities(value: unknown) {
    const data = recovery.parse(value);
    const ids = new Set<string>();
    for (const source of new Set(data.verified.map((r) => r.source))) {
      const { dev, ino } = statSync(join(root, ...parts(source)), { bigint: true });
      if (!ino) throw Error('File identity unavailable');
      ids.add(dev + ':' + ino);
    }
    return { ids, paths: new Set(data.verified.map((r) => r.path)) };
  }
  const a = identities(first),
    b = identities(second);
  const sharedFiles = [...a.ids].filter((id) => b.ids.has(id)).length;
  const uncovered = [...a.paths].filter((path) => !b.paths.has(path)).length;
  return { ...primary, alternateVerified: alternate.verified, sharedFiles, uncovered };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (![4, 5].includes(process.argv.length))
    throw Error('Expected original manifest and one or two recovery maps');
  const manifest = readJsonOrThrow(process.argv[2]),
    first = readJsonOrThrow(process.argv[3]);
  if (process.argv.length === 5) {
    const result = await compareRestoreMaps(
      process.cwd(),
      manifest,
      first,
      readJsonOrThrow(process.argv[4]),
    );
    console.log(JSON.stringify(result));
    process.exitCode = result.sharedFiles || result.uncovered ? 1 : result.missing ? 2 : 0;
  } else {
    const result = await auditRestoreMap(process.cwd(), manifest, first);
    console.log(JSON.stringify(result));
    process.exitCode = result.invalid.length ? 1 : result.missing ? 2 : 0;
  }
}
