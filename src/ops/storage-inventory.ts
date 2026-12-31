/** D7. Aggregate metadata only. No filesystem mutation or output of private paths. */
import { lstatSync, readdirSync } from 'node:fs';
import { join, resolve, parse, sep } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { runSync } from '../core/run-command.js';
import { matches, loadPolicy, type RetentionPolicy } from './runtime-retention.js';

const plan = {
  cache: ['MCP', 'Repopulate on a subsequent approved request'],
  archives: [
    'Connect QA',
    'Verify local image ID and reproduce with docker image save before review',
  ],
  evidence: ['QA', 'Keep until evidence owner releases it'],
  deck: ['Deck', 'Validate against release digest and build recipe'],
  commerce: ['Commerce', 'Preserve state until service owner verifies recovery'],
  backups: ['SRE', 'Rehearse restore separately'],
  checkpoints: ['SRE', 'Verify with checkpoint-manager'],
  connect: ['Connect', 'Run isolated recovery on a test instance'],
  continuity: ['SRE', 'Rehearse with recovery-services'],
  protected: ['Operations', 'Preserve active data and protected stores'],
  review: ['Owner', 'Classify and verify recovery before action'],
} as const;
type Category = keyof typeof plan;
function totals() {
  return { files: 0, bytes: 0, multiLinkFiles: 0, multiLinkBytes: 0 };
}
type Totals = ReturnType<typeof totals>;
function category(name: string, leaf: string, depth: number, policy: RetentionPolicy): Category {
  if (policy.preserve.some((p) => matches(p.path, name))) return 'protected';
  if (
    name === 'mcp-cache' &&
    depth === 1 &&
    /^[a-z0-9_.-]+__[a-z0-9_.-]+__[a-f0-9]{16}\.json$/i.test(leaf)
  )
    return 'cache';
  if (name === 'q8-26-connect' && depth === 1 && /^(before|after|runtime)\.tar$/.test(leaf))
    return 'archives';
  if (name.includes('backup')) return 'backups';
  if (name === 'commerce') return 'commerce';
  if (name.startsWith('gv-deck-')) return 'deck';
  if (/\.(?:db|sqlite)(?:-wal|-shm)?$/.test(leaf)) return 'protected';
  if (/^(?:q8-|qa-|screenshots$|logs$)/.test(name) || leaf.endsWith('.log')) return 'evidence';
  return 'review';
}

function pathState(path: string) {
  let part = parse(path).root;
  for (const segment of path.slice(part.length).split(sep).filter(Boolean)) {
    part = join(part, segment);
    const stat = lstatSync(part, { throwIfNoEntry: false });
    if (!stat) return 'absent';
    if (!stat.isDirectory()) return 'blocked';
  }
  return 'ok';
}

export async function scanStorage(
  root: string,
  policy: RetentionPolicy,
  local?: string,
  limit = 2000000,
  now = Date.now(),
) {
  const sources: [string, string, Category | null][] = [
    ['runtime', resolve(root, '.runtime'), null],
    ['legacy', resolve(root, '.backups'), 'backups'],
    ['connect', resolve(root, 'apps/vanguard-connect/backups'), 'connect'],
    ['snapshots', resolve(root, '.session/snapshots'), 'backups'],
    ['events', resolve(root, '.session/event-snapshots'), 'backups'],
    ['state', resolve(root, '.session/state-backups'), 'backups'],
    ['session', resolve(root, '.session/backups'), 'backups'],
    ['checkpoints', resolve(root, '.session/checkpoints'), 'checkpoints'],
  ];
  if (local)
    sources.splice(1, 0, [
      'continuity',
      resolve(local, 'GentleVanguard/continuity-v1'),
      'continuity',
    ]);
  const scopes: Record<string, Totals> = {},
    groups: Partial<Record<Category, Totals>> = {};
  const skipped = {
    links: 0,
    quarantine: 0,
    errors: 0,
    other: 0,
    limit: false,
    absent: [] as string[],
  };
  const unknown = totals();
  let unknownDirectories = 0,
    entries = 0,
    expiredCacheBytes = 0,
    conditionalArchiveBytes = 0;
  const rule = policy.prune.find((r) => matches(r.path, 'mcp-cache'));
  const cutoff =
    rule && rule.path === 'mcp-cache' && !rule.keepNewest && rule.maxAgeDays > 0
      ? now - rule.maxAgeDays * 86400000
      : -Infinity;
  for (const [key, dir, fixed] of sources) {
    const scope = (scopes[key] = totals());
    try {
      const state = pathState(dir);
      if (state === 'absent') {
        skipped.absent.push(key);
        continue;
      }
      if (state === 'blocked') {
        skipped.links++;
        continue;
      }
    } catch {
      skipped.errors++;
      continue;
    }
    const pending: [string, number, string, boolean][] = [[dir, 0, '', false]];
    while (pending.length) {
      const [parent, depth, first, noPolicy] = pending.pop()!;
      let names;
      try {
        names = readdirSync(parent);
      } catch {
        skipped.errors++;
        continue;
      }
      for (const name of names) {
        if (entries >= limit) {
          skipped.limit = true;
          break;
        }
        if (++entries % 1024 === 0) await pause(3);
        if (name.toLowerCase() === 'artex-report') {
          skipped.quarantine++;
          continue;
        }
        const path = join(parent, name);
        let stat;
        try {
          stat = lstatSync(path);
        } catch {
          skipped.errors++;
          continue;
        }
        if (stat.isSymbolicLink()) {
          skipped.links++;
          continue;
        }
        if (stat.isDirectory()) {
          const unclassified =
            depth === 0 && !fixed
              ? ![...policy.preserve, ...policy.prune].some((p) => matches(p.path, name))
              : noPolicy;
          if (depth === 0 && unclassified) unknownDirectories++;
          pending.push([path, depth + 1, first || name, unclassified]);
          continue;
        }
        if (!stat.isFile()) {
          skipped.other++;
          continue;
        }
        const id = fixed ?? category(first || name, name, depth, policy);
        const group = (groups[id] ??= totals());
        for (const total of noPolicy ? [scope, group, unknown] : [scope, group]) {
          total.files++;
          total.bytes += stat.size;
          if (stat.nlink !== 1) {
            total.multiLinkFiles++;
            total.multiLinkBytes += stat.size;
          }
        }
        if (stat.nlink !== 1) continue;
        if (id === 'cache' && stat.mtimeMs <= cutoff) expiredCacheBytes += stat.size;
        if (id === 'archives') conditionalArchiveBytes += stat.size;
      }
      if (skipped.limit) break;
    }
    if (skipped.limit) break;
  }
  return {
    mode: 'simulation',
    entries,
    scopes,
    groups,
    plan,
    unknownDirectories,
    unknown,
    expiredCacheBytes,
    conditionalArchiveBytes,
    skipped,
  };
}

// Git only reads the index and blob sizes. No hashing or content reads in the worktree.
export function assetInventory(root: string) {
  function git(args: string[], input?: string) {
    const r = runSync('git', args, {
      cwd: root,
      input,
      timeout: 30000,
      maxBuffer: 32 * 1024 * 1024,
      env: {
        GIT_DIR: undefined,
        GIT_WORK_TREE: undefined,
        GIT_INDEX_FILE: undefined,
        GIT_OPTIONAL_LOCKS: '0',
        GIT_NO_LAZY_FETCH: '1',
      },
    });
    if (r.status !== 0) throw Error('Git inventory unavailable');
    return r.stdout;
  }
  const refs = new Map<string, { files: number; kits: number }>();
  for (const record of git([
    'ls-files',
    '--stage',
    '-z',
    '--',
    '.',
    ':(exclude)apps/artex-report/**',
  ]).split('\0')) {
    if (!record) continue;
    const match = /^(\d+) ([a-f0-9]+) (\d)\t([\s\S]+)$/.exec(record);
    if (!match || match[3] !== '0') throw Error('Invalid or unmerged index');
    if (
      !match[1].startsWith('100') ||
      !/\.(?:zip|woff2?|ttf|otf|mp[34]|webm|wav|gif|png|jpe?g|webp|svg|ico|avif)$/i.test(match[4])
    )
      continue;
    const item = refs.get(match[2]) ?? { files: 0, kits: 0 };
    item.files++;
    if (/(?:^|\/)brand-kit\.zip$/i.test(match[4])) item.kits++;
    refs.set(match[2], item);
  }
  const summary = {
    files: 0,
    bytes: 0,
    repeatedBytes: 0,
    repeatedGroups: 0,
    kits: 0,
    kitBytes: 0,
    repeatedKitBytes: 0,
  };
  if (!refs.size) return summary;
  const rows = git(['cat-file', '--batch-check'], [...refs.keys()].join('\n') + '\n');
  for (const row of rows.trim().split(/\r?\n/)) {
    const [oid, type, size] = row.split(' ');
    const item = refs.get(oid);
    if (!item || type !== 'blob' || !/^\d+$/.test(size)) throw Error('Invalid object metadata');
    refs.delete(oid);
    summary.files += item.files;
    summary.bytes += item.files * Number(size);
    summary.repeatedBytes += (item.files - 1) * Number(size);
    if (item.files > 1) summary.repeatedGroups++;
    summary.kits += item.kits;
    summary.kitBytes += item.kits * Number(size);
    summary.repeatedKitBytes += Math.max(item.kits - 1, 0) * Number(size);
  }
  if (refs.size) throw Error('Incomplete Git response');
  return summary;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = process.cwd();
  if (
    process.argv.length !== 2 ||
    pathState(join(root, '.git')) !== 'ok' ||
    pathState(join(root, 'config')) !== 'ok' ||
    !lstatSync(join(root, 'config/runtime-retention.json')).isFile()
  )
    throw Error('Run from primary checkout without arguments');
  const assets = assetInventory(root);
  const result = await scanStorage(root, loadPolicy(root), process.env.LOCALAPPDATA);
  console.log(JSON.stringify({ ...result, assets }));
  if (result.skipped.limit || result.skipped.errors) process.exitCode = 2;
}
