/** Offline drill for a trusted gv-capture-1 manifest. Node 24, no installed packages or SQLite.
 * Never materialize archive paths. Recover the first logical file of every point in memory.
 */
import { createHash } from 'node:crypto';
import { closeSync, fstatSync, lstatSync, openSync, readFileSync, readSync } from 'node:fs';
import { join, parse, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
function check(ok: unknown): asserts ok {
  if (!ok) throw Error('Invalid archive or incomplete read');
}
export function drill(folder: string, expected: string) {
  const root = resolve(folder);
  let part = parse(root).root;
  for (const name of root.slice(part.length).split(sep).filter(Boolean)) {
    part = join(part, name);
    check(name.toLowerCase() !== 'artex-report' && lstatSync(part).isDirectory());
  }
  const meta = join(root, 'capture.json'),
    file = join(root, 'objects.bin');
  for (const path of [meta, file]) {
    const stat = lstatSync(path);
    check(stat.isFile() && stat.nlink === 1 && (path !== meta || stat.size <= 128 * 1024 ** 2));
  }
  const raw = readFileSync(meta);
  check(sha(raw) === expected);
  const m = JSON.parse(raw.toString('utf8'));
  check(m.format === 'gv-capture-1');
  for (const list of [m.entries, m.blocks])
    check(Array.isArray(list) && list.length > 0 && list.length <= 250000);
  const objects = new Map<string, { offset: number; size: number }>();
  const selected = new Map<string, string>();
  const used = new Set<string>(),
    names = new Set<string>();
  const fd = openSync(file, 'r');
  try {
    let stored = 0,
      logical = 0;
    function recover(offset: number, size: number, key: string) {
      const bytes = Buffer.alloc(size);
      let done = 0;
      while (done < size) {
        const n = readSync(fd, bytes, done, size - done, offset + done);
        check(n > 0);
        done += n;
      }
      check(sha(bytes) === key);
    }
    for (const row of m.blocks) {
      check(Array.isArray(row) && row.length === 2);
      const [key, size] = row;
      check(
        typeof key === 'string' &&
          !objects.has(key) &&
          Number.isSafeInteger(size) &&
          size >= 0 &&
          size <= 256 * 1024 ** 2,
      );
      recover(stored, size, key);
      objects.set(key, { offset: stored, size });
      stored += size;
    }
    check(fstatSync(fd).size === stored);
    for (const row of m.entries) {
      check(Array.isArray(row) && row.length === 3);
      const [point, path, key] = row;
      check(
        typeof point === 'string' &&
          /^ckpt-\d{17}-[a-f0-9]{8}$/.test(point) &&
          typeof path === 'string' &&
          path.length > 0 &&
          path.length <= 1024,
      );
      const name = point + '/' + path.toLowerCase(),
        block = objects.get(key);
      check(block && !names.has(name));
      names.add(name);
      used.add(key);
      logical += block.size;
      if (!selected.has(point)) selected.set(point, key);
    }
    check(used.size === objects.size);
    for (const key of selected.values()) {
      const block = objects.get(key);
      check(block);
      recover(block.offset, block.size, key);
    }
    return { samples: selected.size, files: names.size, objects: objects.size, logical, stored };
  } finally {
    closeSync(fd);
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.length !== 4)
    throw Error('Expected archive directory and independent manifest SHA-256');
  console.log(JSON.stringify(drill(process.argv[2], process.argv[3])));
}
