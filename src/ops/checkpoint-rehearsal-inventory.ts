import { lstatSync, readdirSync } from 'node:fs';
import { join, parse, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as pause } from 'node:timers/promises';
import { hasCheckpointManifest } from './checkpoint-manager.js';

export function regularDir(input: string) {
  const path = resolve(input);
  let part = parse(path).root;
  for (const name of path.slice(part.length).split(sep).filter(Boolean)) {
    if (name.toLowerCase() === 'artex-report') throw Error('Quarantine');
    part = join(part, name);
    if (!lstatSync(part).isDirectory()) throw Error('Expected directory');
  }
}

export function points(root: string) {
  const base = join(root, '.session', 'checkpoints');
  const manifests = join(root, '.session', 'manifests');
  regularDir(base);
  regularDir(manifests);
  const entries = readdirSync(base, { withFileTypes: true });
  const ids = entries
    .filter((d) => d.isDirectory() && /^ckpt-\d{17}-[a-f0-9]{8}$/.test(d.name))
    .map((d) => d.name)
    .sort((a, b) => b.localeCompare(a));
  const eligible: string[] = [],
    missing: string[] = [],
    invalid: string[] = [];
  for (const id of ids) {
    const file = lstatSync(join(manifests, id + '.json'), { throwIfNoEntry: false });
    if (!file) missing.push(id);
    else if (file.isFile() && file.nlink === 1 && hasCheckpointManifest(root, id))
      eligible.push(id);
    else invalid.push(id);
  }
  return { eligible, missing, invalid, other: entries.length - ids.length };
}

function totals() {
  return { points: 0, files: 0, logicalBytes: 0, allocatedSingleLinkBytes: 0, shared: 0 };
}

export async function simulateRetention(root: string) {
  const index = points(root);
  const keptBoth = totals(),
    onlyCurrent = totals(),
    excluded = totals(),
    bothCandidates = totals();
  const skipped = { links: 0, errors: 0, quarantine: 0, other: index.other };
  let entries = 0;
  for (const [ids, bucket] of [
    [index.eligible.slice(0, 2), keptBoth],
    [index.eligible.slice(2, 3), onlyCurrent],
    [index.eligible.slice(3), bothCandidates],
    [[...index.missing, ...index.invalid], excluded],
  ] as const) {
    bucket.points = ids.length;
    for (const id of ids) {
      const dir = join(root, '.session', 'checkpoints', id);
      const pending = [dir];
      while (pending.length) {
        const parent = pending.pop()!;
        try {
          if (!lstatSync(parent).isDirectory()) {
            skipped.links++;
            continue;
          }
          for (const leaf of readdirSync(parent)) {
            if (++entries > 450000) throw Error('Exceeded budget');
            if (entries % 1024 === 0) await pause(4);
            if (leaf.toLowerCase() === 'artex-report') {
              skipped.quarantine++;
              continue;
            }
            const path = join(parent, leaf);
            const stat = lstatSync(path);
            if (stat.isDirectory()) pending.push(path);
            else if (stat.isFile()) {
              bucket.files++;
              bucket.logicalBytes += stat.size;
              if (stat.nlink === 1) bucket.allocatedSingleLinkBytes += stat.blocks * 512;
              else bucket.shared++;
            } else skipped.links++;
          }
        } catch (error) {
          if (entries > 450000) throw error;
          skipped.errors++;
        }
      }
    }
  }
  const changed = JSON.stringify(points(root)) !== JSON.stringify(index);
  return {
    changed,
    entries,
    skipped,
    missing: index.missing.length,
    invalid: index.invalid.length,
    keptBoth,
    onlyCurrent,
    bothCandidates,
    excluded,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.length !== 2) throw Error('No arguments');
  regularDir(join(process.cwd(), '.git'));
  const report = await simulateRetention(process.cwd());
  console.log(JSON.stringify(report));
  if (report.changed || report.skipped.errors || report.skipped.other) process.exitCode = 2;
}
