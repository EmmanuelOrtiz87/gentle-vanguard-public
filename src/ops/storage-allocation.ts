/** D7. Attribute each allocated file once across scopes. Never read file contents. */
import { lstatSync, opendirSync, type BigIntStats } from 'node:fs';
import { join, parse, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as pause } from 'node:timers/promises';
import { loadPolicy, matches, type RetentionPolicy } from './runtime-retention.js';

const scopes = {
  cache: '.runtime/mcp-cache',
  snapshots: '.session/snapshots',
  checkpoints: '.session/checkpoints',
};
type Scope = keyof typeof scopes;
type Item = {
  scope: Scope;
  bytes: bigint;
  allocated: bigint;
  links: bigint;
  observed: bigint;
  changed: bigint;
  expired: boolean;
  unstable: boolean;
};

function directory(path: string) {
  let part = parse(path).root;
  for (const segment of path.slice(part.length).split(sep).filter(Boolean)) {
    part = join(part, segment);
    const stat = lstatSync(part, { throwIfNoEntry: false });
    if (!stat) return 'absent';
    if (!stat.isDirectory()) return 'blocked';
  }
  return 'ok';
}

function metrics() {
  return {
    names: 0,
    logicalBytes: 0n,
    uniqueFiles: 0,
    allocatedBytes: 0n,
    repeatedNames: 0,
    externalLinks: 0n,
    sharedBytes: 0n,
    unstableFiles: 0,
    expiredFiles: 0,
    expiredLogicalBytes: 0n,
    expiredAllocatedBytes: 0n,
  };
}

export async function measureAllocation(
  root: string,
  policy: RetentionPolicy,
  maxEntries = 450000,
  now = Date.now(),
) {
  if (!Number.isSafeInteger(maxEntries) || maxEntries < 1) throw Error('Invalid budget');
  const seen = new Map<string, Item>();
  const totals = { cache: metrics(), snapshots: metrics(), checkpoints: metrics() };
  const skipped = {
    errors: 0,
    links: 0,
    unsupported: 0,
    quarantine: 0,
    limit: false,
    absent: [] as Scope[],
  };
  const rules = policy.prune.filter((p) => matches(p.path, 'mcp-cache'));
  const rule = rules[0];
  const enabled =
    rules.length === 1 &&
    rule.path === 'mcp-cache' &&
    (rule.keepNewest ?? 0) === 0 &&
    Number.isFinite(rule.maxAgeDays) &&
    rule.maxAgeDays > 0 &&
    !policy.preserve.some((p) => matches(p.path, 'mcp-cache'));
  const cutoff = enabled ? now - rule.maxAgeDays * 86400000 : -Infinity;
  let entries = 0;
  function add(scope: Scope, stat: BigIntStats, expired: boolean) {
    const total = totals[scope];
    total.names++;
    total.logicalBytes += stat.size;
    if (!stat.ino || stat.nlink < 1n || typeof stat.blocks !== 'bigint' || stat.blocks < 0n) {
      skipped.unsupported++;
      return;
    }
    const key = stat.dev + '/' + stat.ino;
    const allocated = stat.blocks * 512n;
    const old = seen.get(key);
    if (old) {
      total.repeatedNames++;
      old.observed++;
      if (
        old.changed !== stat.ctimeNs ||
        old.links !== stat.nlink ||
        old.observed > old.links ||
        old.bytes !== stat.size ||
        old.allocated !== allocated
      )
        old.unstable = true;
      return;
    }
    seen.set(key, {
      scope,
      bytes: stat.size,
      allocated,
      observed: 1n,
      links: stat.nlink,
      changed: stat.ctimeNs,
      expired,
      unstable: false,
    });
  }
  for (const scope of Object.keys(scopes) as Scope[]) {
    const base = resolve(root, scopes[scope]);
    const pending = [base];
    while (pending.length && !skipped.limit) {
      const dir = pending.pop()!;
      try {
        const state = directory(dir);
        if (state !== 'ok') {
          if (state === 'blocked') {
            skipped.links++;
            if (dir === base) skipped.errors++;
          } else if (dir === base) skipped.absent.push(scope);
          else skipped.errors++;
          continue;
        }
        const handle = opendirSync(dir);
        try {
          for (let entry; (entry = handle.readSync());) {
            if (entries >= maxEntries) {
              skipped.limit = true;
              break;
            }
            if (++entries % 1024 === 0) await pause(4);
            if (entry.name.toLowerCase() === 'artex-report') {
              skipped.quarantine++;
              continue;
            }
            const file = join(dir, entry.name);
            let stat;
            try {
              stat = lstatSync(file, { bigint: true });
            } catch {
              skipped.errors++;
              continue;
            }
            if (stat.isSymbolicLink()) skipped.links++;
            else if (stat.isDirectory()) pending.push(file);
            else if (stat.isFile())
              add(
                scope,
                stat,
                scope === 'cache' &&
                  dir === base &&
                  /^[a-z0-9_.-]+__[a-z0-9_.-]+__[a-f0-9]{16}\.json$/i.test(entry.name) &&
                  Number(stat.mtimeMs) <= cutoff,
              );
            else skipped.unsupported++;
          }
        } finally {
          handle.closeSync();
        }
      } catch {
        skipped.errors++;
      }
    }
    if (skipped.limit) break;
  }
  for (const item of seen.values()) {
    const total = totals[item.scope];
    if (item.unstable) {
      total.unstableFiles++;
      continue;
    }
    total.uniqueFiles++;
    total.allocatedBytes += item.allocated;
    total.externalLinks += item.links - item.observed;
    if (item.links > 1n) total.sharedBytes += item.allocated;
    else if (item.expired) {
      total.expiredFiles++;
      total.expiredLogicalBytes += item.bytes;
      total.expiredAllocatedBytes += item.allocated;
    }
  }
  const partial = !!(
    skipped.limit ||
    skipped.errors ||
    skipped.unsupported ||
    skipped.absent.length ||
    Object.values(totals).some((t) => t.unstableFiles)
  );
  return { entries, partial, skipped, totals, cacheSimulation: enabled };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = process.cwd();
  if (
    process.argv.length !== 2 ||
    directory(join(root, '.git')) !== 'ok' ||
    directory(join(root, 'config')) !== 'ok' ||
    !lstatSync(join(root, 'config/runtime-retention.json')).isFile()
  )
    throw Error('Run from the primary checkout without arguments');
  const output = await measureAllocation(root, loadPolicy(root));
  console.log(JSON.stringify(output, (_, v) => (typeof v === 'bigint' ? String(v) : v)));
  if (output.partial) process.exitCode = 2;
}
