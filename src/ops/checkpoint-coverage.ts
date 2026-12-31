/** D7. Compare session versions, never infer historical completeness or deletion safety. */
import { createHash, timingSafeEqual } from 'node:crypto';
import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { points, regularDir } from './checkpoint-rehearsal-inventory.js';

import { readJsonOrThrow } from '../core/json-io.js';

export function coverage(root: string, reference: string) {
  const before = points(root);
  if (!before.eligible.includes(reference) || before.invalid.length || before.other)
    throw Error('Unexpected inventory');
  const base = join(root, '.session', 'checkpoints');
  const manifest = readJsonOrThrow<{ files: { path: string; sha256: string }[] }>(
    join(root, '.session', 'manifests', reference + '.json'),
  );
  const keys = new Map(manifest.files.map((f) => [f.path.replaceAll('\\', '/'), f.sha256]));
  if (keys.size !== manifest.files.length || !keys.size) throw Error('Invalid reference');
  const seen = new Set<string>();
  let entries = 0;
  const report = [reference, ...before.missing].map((id) => {
    const start = join(base, id);
    const dirs = [start];
    const row = { id, files: 0, same: 0, changed: 0, absent: 0, firstSeen: 0, bytes: 0 };
    while (dirs.length) {
      const parent = dirs.pop()!;
      regularDir(parent);
      for (const name of readdirSync(parent)) {
        if (++entries > 450000 || name.toLowerCase() === 'artex-report')
          throw Error('Unexpected entry');
        const path = join(parent, name);
        const stat = lstatSync(path);
        if (stat.isDirectory()) {
          dirs.push(path);
          continue;
        }
        if (!stat.isFile() || stat.nlink !== 1 || stat.size > 256 * 1024 ** 2)
          throw Error('Unsafe file');
        const key = relative(start, path).split(sep).join('/');
        const hash = createHash('sha256').update(readFileSync(path)).digest('hex');
        const after = lstatSync(path);
        if (after.size !== stat.size || after.mtimeMs !== stat.mtimeMs || after.ino !== stat.ino)
          throw Error('File changed');
        row.files++;
        const expected = keys.get(key);
        if (
          typeof expected === 'string' &&
          /^[a-f0-9]{64}$/.test(expected) &&
          timingSafeEqual(Buffer.from(expected), Buffer.from(hash))
        ) {
          row.same++;
          continue;
        }
        if (id === reference) throw Error('Reference mismatch');
        if (keys.has(key)) row.changed++;
        else row.absent++;
        const version = key + '\0' + hash;
        if (!seen.has(version)) {
          row.firstSeen++;
          row.bytes += stat.size;
          seen.add(version);
        }
      }
    }
    if (id === reference && row.same !== keys.size) throw Error('Incomplete reference');
    return row;
  });
  if (JSON.stringify(before) !== JSON.stringify(points(root))) throw Error('Inventory changed');
  return report.slice(1);
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.length !== 3) throw Error('Expected a single verified checkpoint id');
  for (const row of coverage(process.cwd(), process.argv[2]))
    console.log(Object.values(row).join(' '));
}
