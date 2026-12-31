/** Read-only search for verified copies across dated checkpoint manifests. */
import { createHash } from 'node:crypto';
import { createReadStream, lstatSync, readdirSync, realpathSync } from 'node:fs';
import { resolve, join, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import { readJsonOrThrow } from '../core/json-io.js';

const target = z.object({
  size: z.number().int().nonnegative().safe(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
});
const request = z.object({ missing: z.array(target) });
const manifest = z.object({
  checkpointId: z.string(),
  files: z.array(target.extend({ path: z.string() })),
});

function regularFile(file: string, root: string) {
  if (!file.startsWith(root + sep)) return false;
  const stat = lstatSync(file, { throwIfNoEntry: false });
  return stat?.isFile() && realpathSync(file) === file ? stat : false;
}

export async function findCopies(root: string, input: unknown, excludeCheckpoint?: string) {
  const { missing } = request.parse(input);
  const pending = new Set(missing.map((row) => row.sha256 + ':' + row.size));
  const found = new Map<string, { checkpointId: string; fileIndex: number }>();
  const session = join(realpathSync(root), '.session');
  const folder = join(session, 'manifests');
  if (realpathSync(folder) !== folder) throw new Error('Unexpected manifest directory');
  const issues: { checkpointId: string; reason: string }[] = [];
  let scanned = 0;
  for (const name of readdirSync(folder)
    .filter((n) => /^ckpt-[0-9]{17}-[a-f0-9]{8}\.json$/.test(n))
    .sort()) {
    const file = join(folder, name);
    const checkpointId = name.slice(0, -5);
    if (checkpointId === excludeCheckpoint) continue;
    try {
      if (!regularFile(file, folder)) throw new Error('manifest');
      const data = manifest.parse(readJsonOrThrow(file));
      if (data.checkpointId !== checkpointId) throw new Error('id');
      scanned++;
      const base = join(session, 'checkpoints', checkpointId);
      for (const [fileIndex, row] of data.files.entries()) {
        const key = row.sha256 + ':' + row.size;
        if (!pending.has(key)) continue;
        const path = resolve(base, row.path);
        try {
          const stat = regularFile(path, base);
          if (!stat || stat.size !== row.size) continue;
          const digest = createHash('sha256');
          for await (const chunk of createReadStream(path)) digest.update(chunk);
          if (digest.digest('hex') !== row.sha256) continue;
          found.set(key, { checkpointId, fileIndex });
          pending.delete(key);
        } catch (error) {
          issues.push({
            checkpointId,
            reason: error instanceof Error ? error.name : 'unreadable file',
          });
        }
      }
    } catch (error) {
      issues.push({
        checkpointId,
        reason: error instanceof Error ? error.name : 'unreadable manifest',
      });
    }
  }
  const matches = missing.flatMap(({ sha256, size }, index) => {
    const hit = found.get(sha256 + ':' + size);
    return hit ? [{ index, ...hit }] : [];
  });
  return {
    scanned,
    targets: missing.length,
    matches,
    remaining: missing.length - matches.length,
    issues,
  };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.length !== 3) throw new Error('Expected a recovery map');
  const result = await findCopies(process.cwd(), readJsonOrThrow(process.argv[2]));
  console.log(JSON.stringify(result));
  if (result.issues.length) process.exitCode = 1;
  else if (result.remaining) process.exitCode = 2;
}
