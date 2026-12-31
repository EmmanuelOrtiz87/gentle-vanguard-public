/** Only explicitly identified directories without a manifest. Caller supplies private storage. */
import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { points, regularDir } from './checkpoint-rehearsal-inventory.js';

export function* capture(root: string, approved: readonly string[]) {
  const check = () => {
    const index = points(root);
    if (
      !approved.length ||
      index.other ||
      index.invalid.length ||
      JSON.stringify(index.missing) !== JSON.stringify(approved)
    )
      throw Error('Inventory mismatch');
  };
  check();
  let entries = 0;
  for (const point of approved) {
    const start = join(root, '.session', 'checkpoints', point);
    const pending = [start];
    let count = 0;
    while (pending.length) {
      const parent = pending.pop()!;
      regularDir(parent);
      for (const name of readdirSync(parent)) {
        if (++entries > 450000 || name.toLowerCase() === 'artex-report')
          throw Error('Unexpected entry');
        const full = join(parent, name);
        const before = lstatSync(full);
        if (before.isDirectory()) {
          pending.push(full);
          continue;
        }
        if (!before.isFile() || before.nlink !== 1 || before.size > 256 * 1024 ** 2)
          throw Error('Unsafe file');
        const data = readFileSync(full);
        const after = lstatSync(full);
        if (
          before.ino !== after.ino ||
          before.size !== data.length ||
          after.size !== data.length ||
          before.mtimeMs !== after.mtimeMs
        )
          throw Error('Source changed');
        count++;
        yield { point, path: relative(start, full).split(sep).join('/'), data };
      }
    }
    if (!count) throw Error('Empty directory');
  }
  check();
}
