/** Cold service drill. Reads continuity points only, never opens the originals. */
import Database from 'better-sqlite3';
import { randomUUID } from 'node:crypto';
import { constants, copyFileSync, lstatSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runSync } from '../core/run-command.js';
import { digest } from '../database/nexus/historical-backup.js';
import { recoveryWindow } from '../database/nexus/recovery-objectives.js';
import { engramExecutable, labEnvironment } from '../knowledge/engram-native-lab.js';
import { extractToolText, parseMcpStdout } from '../knowledge/engram-mcp-session.js';
import { resolveEngramDbPath } from '../knowledge/engram-paths.js';
import { continuityBase, readReceipt } from './continuity-backup.js';

type Store = 'engram' | 'nexus';
export async function stagePoint(
  base: string,
  store: Store,
  source: string,
  dir: string,
  now: number,
) {
  const root = join(base, store);
  if (!lstatSync(root).isDirectory()) throw Error('Invalid point root');
  const id = readdirSync(root)
    .filter((n) => /^\d{13}$/.test(n))
    .sort()
    .at(-1);
  if (!id || Number(id) > now) throw Error('Missing point or clock drift');
  const folder = join(root, id);
  const receipt = readReceipt(folder, id, source, store);
  const file = join(dir, store === 'engram' ? 'engram.db' : 'gentle-vanguard.db');
  copyFileSync(join(folder, 'copy.db'), file, constants.COPYFILE_EXCL);
  if ((await digest(file)) !== receipt.sha256) throw Error('Damaged recovery point');
  const db = new Database(file, { readonly: true, fileMustExist: true });
  try {
    const from = store === 'engram' ? 'observations WHERE deleted_at IS NULL' : 'events';
    if (
      db.pragma('integrity_check', { simple: true }) !== 'ok' ||
      db
        .prepare('SELECT count(*) FROM ' + from)
        .pluck()
        .get() !== receipt.rows
    )
      throw Error('Invalid snapshot');
  } finally {
    db.close();
  }
  const window = recoveryWindow({ store, date: new Date(Number(id)).toISOString() }, now);
  return { store, id, ...window };
}

function memory(dir: string) {
  const exe = engramExecutable();
  if (!exe) throw Error('Engram unavailable');
  const opts = { cwd: dir, env: labEnvironment(dir), timeout: 30000 };
  function call(name: string, args: Record<string, unknown>) {
    const input =
      [
        {
          id: 1,
          method: 'initialize',
          params: {
            protocolVersion: '2025-03-26',
            capabilities: {},
            clientInfo: { name: 'gv-drill', version: '1' },
          },
        },
        { method: 'notifications/initialized' },
        { id: 2, method: 'tools/call', params: { name, arguments: args } },
      ]
        .map((m) => JSON.stringify({ jsonrpc: '2.0', ...m }))
        .join('\n') + '\n';
    const out = runSync(exe!, ['mcp'], { ...opts, input });
    if (out.status !== 0) throw Error('MCP process failed');
    const replies = parseMcpStdout(out.stdout) as Array<{
      id?: number;
      error?: unknown;
      result?: { isError?: boolean };
    }>;
    const r = replies.filter((v) => v?.id === 2);
    if (r.length !== 1 || r[0].error || r[0].result?.isError) throw Error('MCP rejected ' + name);
    return extractToolText(r[0].result) ?? '';
  }
  const db = new Database(join(dir, 'engram.db'), { readonly: true, fileMustExist: true });
  let sample;
  try {
    sample = db
      .prepare(
        "SELECT id,title FROM observations WHERE deleted_at IS NULL AND project='gentle-vanguard' AND length(title) BETWEEN 6 AND 90 ORDER BY id DESC LIMIT 1",
      )
      .get() as { id: number; title: string } | undefined;
  } finally {
    db.close();
  }
  if (
    !sample ||
    !call('mem_get_observation', { id: sample.id, project: 'gentle-vanguard' }).includes(
      sample.title,
    )
  )
    throw Error('Restored observation unavailable');
  const token = 'd5' + randomUUID().replaceAll('-', '');
  const witness = 'proof' + randomUUID().replaceAll('-', '');
  const saved = runSync(exe, ['save', witness, token, '--project', 'gv-drill'], opts);
  if (
    saved.status !== 0 ||
    !call('mem_search', { query: token, project: 'gv-drill' }).includes(witness)
  )
    throw Error('Engram restart failed');
}

async function nexus(dir: string) {
  // Invoked once in a dedicated CLI process, before loading the singleton.
  process.env.GENTLE_VANGUARD_DB_DIR = dir;
  process.env.GENTLE_VANGUARD_DB_FILE = 'gentle-vanguard.db';
  const { DatabaseManager } = await import('../database/nexus/manager.js');
  if (DatabaseManager.configuredPath !== join(dir, 'gentle-vanguard.db'))
    throw Error('Nexus was initialized outside the drill');
  const tenant = randomUUID();
  function open() {
    const manager = DatabaseManager.getInstance();
    if (manager.database.name !== join(dir, 'gentle-vanguard.db'))
      throw Error('Unexpected database');
    return manager;
  }
  try {
    const service = open();
    const row = service.database
      .prepare('SELECT tenant_id,id FROM events ORDER BY created_at DESC,id LIMIT 1')
      .get() as { tenant_id: string; id: number };
    if (!service.events.getRecentEvents(row.tenant_id, 1000).some((e) => e.id === row.id))
      throw Error('Restored event unavailable');
    service.events.insertEvent(tenant, 'recovery-test');
    DatabaseManager.resetInstance();
    if (open().events.getRecentEvents(tenant, 1)[0]?.type !== 'recovery-test')
      throw Error('Nexus restart failed');
  } finally {
    DatabaseManager.resetInstance();
  }
}

async function drill() {
  const started = performance.now(),
    now = Date.now();
  const base = continuityBase(process.env.LOCALAPPDATA!, 'inspect');
  const dir = mkdtempSync(join(tmpdir(), 'gv-recovery-'));
  try {
    const points = [
      await stagePoint(base, 'engram', resolveEngramDbPath(), dir, now),
      await stagePoint(base, 'nexus', resolve('.runtime', 'gentle-vanguard.db'), dir, Date.now()),
    ];
    memory(dir);
    const memoryMs = Math.ceil(performance.now() - started);
    await nexus(dir);
    const elapsedMs = Math.ceil(performance.now() - started);
    const within = points.every(
      (p) => p.ageSeconds >= 0 && p.ageSeconds <= p.rpoSeconds && elapsedMs <= p.rtoSeconds * 1000,
    );
    return { points, memoryMs, elapsedMs, within };
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.length !== 2 || !process.env.LOCALAPPDATA)
    throw Error('Use recovery-services without arguments');
  const report = await drill();
  console.log(JSON.stringify(report));
  if (!report.within) process.exitCode = 1;
}
