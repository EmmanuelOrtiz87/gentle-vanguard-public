/** Offline inventory capture. Does not certify the historical directories or authorize pruning. */
import { createHash } from 'node:crypto';
import {
  closeSync,
  fsyncSync,
  lstatSync,
  openSync,
  readSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { readJsonOrThrow } from '../core/json-io.js';
import { regularDir } from './checkpoint-rehearsal-inventory.js';
import { digest } from '../database/nexus/historical-backup.js';

const id = z.string().regex(/^ckpt-\d{17}-[a-f0-9]{8}$/);
const hash = z.string().regex(/^[0-9a-f]{64}$/);
const file = z
  .string()
  .min(1)
  .max(1024)
  .refine((p) =>
    p
      .split('/')
      .every(
        (s) =>
          s &&
          !/[. ]$/u.test(s) &&
          !/[\\:*?"<>|]/u.test(s) &&
          ![...s].some((c) => c.charCodeAt(0) < 32) &&
          !/^(artex-report|con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(s),
      ),
  );
const index = z
  .object({
    format: z.literal('gv-capture-1'),
    created: z.string().datetime(),
    entries: z
      .array(z.tuple([id, file, hash]))
      .min(1)
      .max(250000),
    blocks: z
      .array(
        z.tuple([
          hash,
          z
            .number()
            .int()
            .min(0)
            .max(256 * 1024 ** 2),
        ]),
      )
      .min(1)
      .max(250000),
  })
  .strict();
type Input = { point: string; path: string; data: Buffer };
function fingerprint(data: Buffer) {
  return createHash('sha256').update(data).digest('hex');
}
function admit(names: Set<string>, point: string, path: string) {
  const key = point + '/' + path.toLowerCase();
  if (names.has(key)) throw Error('Duplicate entry');
  names.add(key);
}
export async function pack(dir: string, inputs: Iterable<Input>) {
  regularDir(dir);
  const names = new Set<string>(),
    sizes = new Map<string, number>();
  const entries: z.infer<typeof index>['entries'] = [];
  const fd = openSync(join(dir, 'objects.bin'), 'wx', 0o600);
  let logical = 0,
    stored = 0;
  try {
    for (const { point, path, data } of inputs) {
      id.parse(point);
      file.parse(path);
      if (entries.length >= 250000 || data.length > 256 * 1024 ** 2) throw Error('Capture limit');
      admit(names, point, path);
      const key = fingerprint(data);
      if (!sizes.has(key)) {
        if (writeSync(fd, data) !== data.length) throw Error('Incomplete write');
        sizes.set(key, data.length);
        stored += data.length;
      }
      entries.push([point, path, key]);
      logical += data.length;
    }
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  const manifest = join(dir, 'capture.json');
  const meta = index.parse({
    format: 'gv-capture-1',
    created: new Date().toISOString(),
    entries,
    blocks: [...sizes],
  });
  writeFileSync(manifest, JSON.stringify(meta), { flag: 'wx', mode: 0o600, flush: true });
  return {
    manifestHash: await digest(manifest),
    files: entries.length,
    objects: sizes.size,
    logical,
    stored,
  };
}

async function inspect(dir: string, expected: string, target?: Pick<Input, 'point' | 'path'>) {
  regularDir(dir);
  const manifest = join(dir, 'capture.json'),
    objects = join(dir, 'objects.bin');
  for (const path of [manifest, objects]) {
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.nlink !== 1 || (path === manifest && stat.size > 128 * 1024 ** 2))
      throw Error('Unexpected archive file');
  }
  if ((await digest(manifest)) !== hash.parse(expected)) throw Error('Manifest mismatch');
  const m = index.parse(readJsonOrThrow(manifest));
  const names = new Set<string>(),
    seen = new Set<string>(),
    used = new Set<string>();
  let selected: string | undefined, restored: Buffer | undefined;
  for (const [point, path, key] of m.entries) {
    if (target?.point === point && target.path === path) selected = key;
    admit(names, point, path);
    used.add(key);
  }
  const fd = openSync(objects, 'r');
  let offset = 0;
  try {
    for (const [key, size] of m.blocks) {
      if (seen.has(key) || !used.has(key)) throw Error('Unexpected object');
      const data = Buffer.allocUnsafe(size);
      if (readSync(fd, data, 0, size, offset) !== size || fingerprint(data) !== key)
        throw Error('Object mismatch');
      if (key === selected) restored = data;
      seen.add(key);
      offset += size;
    }
    if (offset !== lstatSync(objects).size || seen.size !== used.size)
      throw Error('Incomplete archive');
  } finally {
    closeSync(fd);
  }
  if ((await digest(manifest)) !== expected) throw Error('Manifest changed');
  return { restored, stats: { files: names.size, objects: seen.size, stored: offset } };
}

export async function verifyPack(dir: string, expected: string) {
  return (await inspect(dir, expected)).stats;
}
/** Never materialize an archive-supplied path on the host. */
export async function recoverEntry(dir: string, expected: string, point: string, path: string) {
  const { restored } = await inspect(dir, expected, { point, path });
  if (!restored) throw Error('Entry unavailable');
  return restored;
}
