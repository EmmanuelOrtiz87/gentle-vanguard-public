#!/usr/bin/env node
/**
 * Unit Tests: process-hygiene (native orphan/zombie reaper)
 *
 * Covers the PURE analyzer (analyzeProcesses) with fake snapshots — no
 * PowerShell, no real kills. Regression guards for the four garbage shapes:
 * duplicate daemons, hung one-shots, aged daemons and stale PID files.
 */

import { test } from 'node:test';
import assert from 'node:assert';
import { mkdtempSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  analyzeProcesses,
  guardGitRepoConfig,
  DEFAULT_OPTIONS,
  parseWindowsProcessSnapshot,
  type ProcessSnapshot,
  type ProcessInfo,
} from '../../src/core/process-hygiene.ts';

const REPO = process.cwd();

function proc(
  pid: number,
  ppid: number,
  cmdline: string,
  ageHours = 0,
  name = 'node.exe',
): ProcessInfo {
  return {
    pid,
    ppid,
    name,
    created: new Date(Date.now() - ageHours * 3_600_000).toISOString(),
    cmdline,
  };
}

function snap(
  repoProcesses: ProcessInfo[],
  livePids: number[],
  pidFiles: Record<string, string> = {},
): ProcessSnapshot {
  return {
    repoProcesses,
    livePids: new Set(livePids),
    portOwners: new Map(),
    pidFiles: new Map(Object.entries(pidFiles)),
  };
}

const OPTS = { ...DEFAULT_OPTIONS };

test('Voicebox stays attached only to a live Voice Studio API, including Windows venv', () => {
  const api = proc(
    100,
    8,
    'node --import tsx "' + join(REPO, 'apps/voice-studio/server/server.ts') + '"',
    4,
  );
  const root = join(REPO, '.runtime/voicebox-runtime');
  const args =
    ' -E -s -m backend.server --parent-pid 100 --host 127.0.0.1 --port 17493 --data-dir ' +
    join(root, 'data');
  const launcher = proc(
    101,
    100,
    join(root, 'fast-073/env/Scripts/python.exe') + args,
    3,
    'python.exe',
  );
  const worker = proc(102, 101, '"C:/Python/python.exe"' + args, 2, 'python.exe');
  const live = [100, 101, 102];
  const result = analyzeProcesses(snap([worker, launcher, api], live), OPTS);
  assert.deepEqual(result.findings, []);
  assert.ok(
    result.keptHealthy.some(
      (p) => p.pid === 101 && p.classId === 'app-server:voice-studio:voicebox',
    ),
  );
  for (const snapshot of [
    snap([launcher], [101]),
    snap([api, launcher], [101]),
    snap([api, { ...launcher, cmdline: launcher.cmdline.replace('pid 100', 'pid 999') }], live),
    snap([api, { ...launcher, cmdline: launcher.cmdline.replace('127.0.0.1', '0.0.0.0') }], live),
    snap([{ ...api, created: new Date().toISOString() }, launcher], live),
  ]) {
    assert.ok(
      analyzeProcesses(snapshot, OPTS).findings.some(
        (f) => f.pid === 101 && f.action === 'kill' && f.kind === 'hung-oneshot',
      ),
    );
  }
  const dup = proc(103, 100, launcher.cmdline, 1, 'python.exe');
  const duplicates = analyzeProcesses(snap([api, launcher, dup], [...live, 103]), OPTS);
  assert.deepEqual(
    duplicates.findings.map((f) => [f.kind, f.action]),
    [['duplicate-daemon', 'report']],
  );
});

test('Connect keeps one on-demand Help server while active, without a persistent daemon registration', () => {
  const script = join(REPO, 'apps', 'vanguard-connect', 'server', 'server.ts');
  const help = proc(16174, 988, `node --import tsx "${script}" ${'a'.repeat(64)}`, 48);
  const { findings, keptHealthy } = analyzeProcesses(snap([help], [help.pid]), OPTS);
  assert.deepEqual(findings, []);
  assert.equal(keptHealthy[0]?.classId, 'app-server:vanguard-connect:api');
});

test('Malabis operational server, demo proxy and demo upstream are kept independently', () => {
  const server = `"${join(REPO, 'apps', 'malabis-web', 'server', 'server.mjs')}"`;
  const proxy = `"${join(REPO, 'apps', 'malabis-web', 'tests', 'checkout-demo.mjs')}"`;
  const processes = [
    proc(8100, 1, `node ${server}`, 25),
    proc(8218, 2, `node ${proxy}`, 25),
    proc(8219, 8218, `node ${server} --malabis-demo-upstream`, 25),
  ];
  const { findings, keptHealthy } = analyzeProcesses(snap(processes, [8100, 8218, 8219]), OPTS);
  assert.ok(!findings.some((finding) => finding.action === 'kill'));
  assert.deepStrictEqual(keptHealthy.map(({ pid }) => pid).sort(), [8100, 8218, 8219]);
});

test('duplicate daemon: non-port-owner websocket-server is killed, owner kept', () => {
  const owner = proc(
    32868,
    26192,
    `"node.exe" --import tsx ${REPO}\\apps\\web-dashboard\\server\\websocket-server.ts`,
    0.2,
  );
  const dup = proc(
    14960,
    26192,
    `"node.exe" --import tsx ${REPO}\\apps\\web-dashboard\\server\\websocket-server.ts`,
    0.1,
  );
  const s = snap([owner, dup], [32868, 14960, 26192], {
    [join('.runtime', 'dashboard-ws.pid')]: '32868',
  });
  s.portOwners.set(8080, 32868); // port file wsPort=8080 is read from disk; emulate via keeper pidfile
  const { findings, keptHealthy } = analyzeProcesses(s, OPTS);
  const dupFindings = findings.filter((f) => f.kind === 'duplicate-daemon');
  assert.strictEqual(dupFindings.length, 1, 'exactly one duplicate finding');
  assert.strictEqual(dupFindings[0].pid, 14960, 'the non-pidfile instance is the duplicate');
  assert.strictEqual(dupFindings[0].action, 'kill');
  assert.ok(
    keptHealthy.some((k) => k.classId === 'websocket-server' && k.pid === 32868),
    'owner kept healthy',
  );
});

test('hung one-shot: dead parent + age > minAgeMin is killed; young one spared', () => {
  const hung = proc(
    19948,
    11372,
    `"node.exe" --import tsx ${REPO}\\src\\multitenant\\ci-rollback-engine.ts --action status`,
    1.5,
  );
  const fresh = proc(20100, 11372, `"node.exe" --import tsx ${REPO}\\src\\some-once.ts`, 0.05); // 3 min
  const s = snap([hung, fresh], [19948, 20100], {}); // parent 11372 NOT in live set → dead
  const { findings } = analyzeProcesses(s, OPTS);
  const hungFindings = findings.filter((f) => f.kind === 'hung-oneshot');
  assert.strictEqual(hungFindings.length, 1);
  assert.strictEqual(hungFindings[0].pid, 19948);
  assert.strictEqual(hungFindings[0].action, 'kill');
  assert.ok(!findings.some((f) => f.pid === 20100), 'fresh one-shot spared');
});

test('one-shot with LIVE parent is never killed (active agent work)', () => {
  const active = proc(
    20200,
    9999,
    `"node.exe" --import tsx ${REPO}\\src\\research\\deep-analysis.ts`,
    2,
  );
  const s = snap([active], [20200, 9999], {}); // parent 9999 alive
  const { findings } = analyzeProcesses(s, OPTS);
  const for20200 = findings.filter((f) => f.pid === 20200);
  assert.ok(
    for20200.every((f) => f.action === 'report'),
    'report-only, never kill',
  );
});

test('aged daemon (token-ingest > 24h) is recycled whole when recycleAged', () => {
  const aged = proc(
    25672,
    38772,
    `"node.exe" --import tsx ${REPO}\\src\\tokens\\token-ingest.ts --watch 30`,
    74,
  );
  const s = snap([aged], [25672], { '.runtime\\token-ingest.pid': '25672' });
  const { findings } = analyzeProcesses(s, { ...OPTS, recycleAged: true });
  const agedFindings = findings.filter((f) => f.kind === 'aged-daemon');
  assert.strictEqual(agedFindings.length, 1);
  assert.strictEqual(agedFindings[0].pid, 25672);
  assert.strictEqual(agedFindings[0].action, 'recycle');
  // with recycling disabled the same daemon is only kept healthy
  const { keptHealthy } = analyzeProcesses(s, { ...OPTS, recycleAged: false });
  assert.ok(keptHealthy.some((k) => k.classId === 'token-ingest-daemon' && k.pid === 25672));
});

test('aged daemon with respawn=client (codegraph-mcp) is NEVER recycled', () => {
  const aged = proc(
    11016,
    11372,
    `"node.exe" --import loader ${REPO}\\src\\codegraph-mcp-server-start.ts`,
    40,
  );
  const s = snap([aged], [11016], {});
  const { findings } = analyzeProcesses(s, { ...OPTS, recycleAged: true });
  assert.ok(!findings.some((f) => f.pid === 11016), 'client-owned MCP stays untouched');
});

test('stale pidfile (dead PID) is cleaned', () => {
  const s = snap([], [123], { '.runtime\\dashboard-vite.pid': '45999' }); // 45999 dead
  const { findings } = analyzeProcesses(s, OPTS);
  const stale = findings.filter((f) => f.kind === 'stale-pidfile');
  assert.strictEqual(stale.length, 1);
  assert.strictEqual(stale[0].action, 'clean-pidfile');
});

test('pidfile pointing at a LIVE pid is not flagged (legit global-path child)', () => {
  const s = snap([], [123, 8500], { '.runtime\\codegraph-mcp-server.pid': '8500' }); // 8500 alive
  const { findings } = analyzeProcesses(s, OPTS);
  assert.ok(!findings.some((f) => f.kind === 'stale-pidfile'), 'live pidfile left alone');
});

test('leftover headless chrome older than threshold is killed', () => {
  const chrome = proc(
    77001,
    1,
    `"chrome.exe" --headless=new --user-data-dir=${REPO}\\.runtime\\shots about:blank`,
    2,
    'chrome.exe',
  );
  const s = snap([chrome], [77001], {});
  const { findings } = analyzeProcesses(s, OPTS);
  const hc = findings.filter((f) => f.kind === 'headless-chrome');
  assert.strictEqual(hc.length, 1);
  assert.strictEqual(hc[0].action, 'kill');
});

test('watchdogs classify before their supervised servers (order matters)', () => {
  const wd = proc(
    26192,
    11372,
    `"node.exe" --import tsx ${REPO}\\src\\dashboard-ws-autostart.ts --quiet --watch`,
    0.2,
  );
  const s = snap([wd], [26192], {});
  const { keptHealthy } = analyzeProcesses(s, OPTS);
  assert.ok(
    keptHealthy.some((k) => k.classId === 'ws-watchdog' && k.pid === 26192),
    'watchdog matched its own class, not websocket-server',
  );
});

test('vite dev server matches vite-server class, not skill-server', () => {
  const vite = proc(
    16580,
    26628,
    `"node.exe" ${REPO}\\apps\\web-dashboard\\node_modules\\vite\\bin\\vite.js`,
    0.5,
  );
  const skill = proc(
    38196,
    32868,
    `"node.exe" ${REPO}\\apps\\web-dashboard\\server\\scripts\\skill-server.ts`,
    0.5,
  );
  const s = snap([vite, skill], [16580, 38196, 26628, 32868], {
    '.runtime\\dashboard-vite.pid': '16580',
  });
  const { keptHealthy, findings } = analyzeProcesses(s, OPTS);
  assert.ok(
    keptHealthy.some((k) => k.classId === 'vite-server' && k.pid === 16580),
    'vite classified',
  );
  // skill-server is a live-parent repo process → report-only at most
  assert.ok(
    !findings.some((f) => f.pid === 38196 && f.action !== 'report'),
    'skill-server never killed',
  );
});

test('keeps independent stdio skill servers attached to separate live clients', () => {
  const copilot = proc(37488, 12840, `"node.exe" dist/scripts/mcp/skill-server.js`, 0.3);
  const dashboard = proc(
    10008,
    30772,
    `"node.exe" ${REPO}\\apps\\web-dashboard\\node_modules\\tsx\\dist\\cli.mjs ${REPO}\\scripts\\mcp\\skill-server.ts`,
    0.1,
  );
  const s = snap([copilot, dashboard], [37488, 12840, 10008, 30772]);

  const { findings, keptHealthy } = analyzeProcesses(s, OPTS);

  assert.ok(!findings.some((f) => f.kind === 'duplicate-daemon'));
  assert.deepStrictEqual(
    keptHealthy.filter((daemon) => daemon.classId === 'skill-server').map((daemon) => daemon.pid),
    [10008, 37488],
  );
});

test('still cleans redundant skill servers under the same live client', () => {
  const older = proc(37488, 12840, `"node.exe" dist/scripts/mcp/skill-server.js`, 0.3);
  const newer = proc(10008, 12840, `"node.exe" dist/scripts/mcp/skill-server.js`, 0.1);
  const s = snap([older, newer], [37488, 10008, 12840]);

  const { findings, keptHealthy } = analyzeProcesses(s, OPTS);

  assert.deepStrictEqual(
    findings.filter((f) => f.kind === 'duplicate-daemon').map((f) => f.pid),
    [37488],
  );
  assert.ok(
    keptHealthy.some((daemon) => daemon.classId === 'skill-server' && daemon.pid === 10008),
  );
});

test('recognizes live non-node client parents for independent stdio skill servers', () => {
  const output = [
    '19484\t37172\tcopilot.exe\t2026-10-20T01:00:00.000Z\tcopilot.exe --server --stdio',
    '7140\t24788\tnode.exe\t2026-10-20T01:30:00.000Z\twebsocket-server.ts',
    '17012\t19484\tnode.exe\t2026-10-20T01:40:00.000Z\tnode.exe dist/scripts/mcp/skill-server.js',
    '39340\t7140\tnode.exe\t2026-10-20T01:45:00.000Z\tnode.exe tsx/cli.mjs scripts/mcp/skill-server.ts',
  ].join('\n');
  const { repoProcesses, livePids } = parseWindowsProcessSnapshot(output, new Map());

  assert.ok(livePids.has(19484), 'Copilot client PID is tracked as live');
  assert.ok(
    !repoProcesses.some((process) => process.pid === 19484),
    'the external Copilot client is not treated as a repo daemon',
  );

  const { findings, keptHealthy } = analyzeProcesses(
    {
      repoProcesses,
      livePids,
      portOwners: new Map(),
      pidFiles: new Map(),
    },
    OPTS,
  );
  assert.ok(!findings.some((finding) => finding.classId === 'skill-server'));
  assert.deepStrictEqual(
    keptHealthy
      .filter((daemon) => daemon.classId === 'skill-server')
      .map((daemon) => daemon.pid)
      .sort((a, b) => a - b),
    [17012, 39340],
  );
});

test('does not classify a daemon from another checkout as a repo process', () => {
  const localPid = 26772;
  const foreignPid = 38292;
  const foreignPosixPid = 38293;
  const localServer = join(process.cwd(), 'apps', 'command-center', 'server.ts');
  const foreignServer = 'C:\\external\\gentle-vanguard\\apps\\command-center\\server.ts';
  const foreignPosixServer = '/external/gentle-vanguard/apps/command-center/server.ts';
  const pidFiles = new Map([[join('.runtime', 'command-center.pid'), String(localPid)]]);
  // Relative creation times: a hardcoded ISO date ages past DEFAULT_OPTIONS
  // (maxAgeHours: 24, recycleAged: true) and the command-center keeper is then
  // legitimately RECYCLED instead of kept healthy — unrelated to the
  // cross-checkout protection this test guards.
  const createdMinAgo = (minutes: number): string =>
    new Date(Date.now() - minutes * 60_000).toISOString();
  const output = [
    `${localPid}\t1000\tnode.exe\t${createdMinAgo(30)}\t"node.exe" --import tsx "${localServer}"`,
    `${foreignPid}\t2000\tnode.exe\t${createdMinAgo(31)}\t"node.exe" --import tsx "${foreignServer}"`,
    `${foreignPosixPid}\t2000\tnode.exe\t${createdMinAgo(32)}\tnode --import tsx ${foreignPosixServer}`,
  ].join('\n');

  const { repoProcesses, livePids } = parseWindowsProcessSnapshot(output, pidFiles);
  const { findings, keptHealthy } = analyzeProcesses(
    {
      repoProcesses,
      livePids,
      portOwners: new Map(),
      pidFiles,
    },
    OPTS,
  );

  assert.ok(livePids.has(foreignPid), 'foreign process remains visible for parent-liveness checks');
  assert.ok(
    livePids.has(foreignPosixPid),
    'foreign POSIX process remains visible for parent checks',
  );
  assert.ok(repoProcesses.some((process) => process.pid === localPid));
  assert.ok(
    !repoProcesses.some((process) => process.pid === foreignPid || process.pid === foreignPosixPid),
    'foreign checkout daemons are outside the set this worktree can manage',
  );
  assert.ok(
    !findings.some((finding) => finding.pid === foreignPid || finding.pid === foreignPosixPid),
  );
  assert.ok(
    keptHealthy.some((daemon) => daemon.classId === 'command-center' && daemon.pid === localPid),
  );
});

test('relative daemon paths are managed only by the current worktree pidfile owner', () => {
  const localPid = 26774;
  const foreignPid = 38294;
  const pidFiles = new Map([[join('.runtime', 'spike-guard.pid'), String(localPid)]]);
  const command = 'node --import tsx src/core/token-spike-guard-daemon.ts';
  const output = [
    `${localPid}\t1000\tnode.exe\t${new Date().toISOString()}\t${command}`,
    `${foreignPid}\t2000\tnode.exe\t${new Date().toISOString()}\t${command}`,
  ].join('\n');

  const { repoProcesses, livePids } = parseWindowsProcessSnapshot(output, pidFiles);
  const { findings, keptHealthy } = analyzeProcesses(
    {
      repoProcesses,
      livePids,
      portOwners: new Map(),
      pidFiles,
    },
    OPTS,
  );

  assert.ok(livePids.has(foreignPid), 'foreign process remains visible for parent-liveness checks');
  assert.ok(repoProcesses.some((process) => process.pid === localPid));
  assert.ok(!repoProcesses.some((process) => process.pid === foreignPid));
  assert.ok(!findings.some((finding) => finding.pid === foreignPid));
  assert.ok(
    keptHealthy.some(
      (daemon) => daemon.classId === 'spike-guard-daemon' && daemon.pid === localPid,
    ),
  );
});

test('static app servers (node serve-static) are protected classes, not hung one-shots', () => {
  // academy: start.sh shape (node serve-static, post-migración 2026-10) —
  // pidfile records the msys nohup wrapper pid (alive, but not a class
  // instance itself).
  const academy = proc(
    33728,
    17396,
    `"node.exe" ${REPO}\\tools\\serve-static.mjs 4173 ${REPO}\\apps\\academy-web --no-store`,
    2,
  );
  // design-hub: legacy python shape — still classified during the transition
  // (pre-migration process adopted by a hygiene sweep).
  const hub = proc(
    888,
    7,
    `python -m http.server 8095 --bind 127.0.0.1 --directory ${REPO}\\apps\\design-hub`,
    26,
    'python.exe',
  );
  // academy-landing: CC shape (node serve-static, absolute paths, dead parent).
  const landing = proc(
    40404,
    7,
    `"node.exe" ${REPO}\\tools\\serve-static.mjs 4174 ${REPO}\\apps\\academy-landing`,
    26,
  );
  const s = snap([academy, hub, landing], [33728, 17396, 888, 40404], {
    '.runtime\\app-academy-http.pid': '17396',
    '.runtime\\app-design-hub-http.pid': '888',
    '.runtime\\app-academy-landing-http.pid': '40404',
  });
  const { findings, keptHealthy } = analyzeProcesses(s, OPTS);
  assert.ok(
    !findings.some((f) => f.pid === 33728 || f.pid === 888 || f.pid === 40404),
    'static app servers never flagged (regression: session-close reaper killed academy)',
  );
  assert.ok(!findings.some((f) => f.kind === 'stale-pidfile'), 'pidfiles point at live pids');
  assert.ok(keptHealthy.some((k) => k.classId === 'app-academy-http' && k.pid === 33728));
  assert.ok(keptHealthy.some((k) => k.classId === 'app-design-hub-http' && k.pid === 888));
  assert.ok(keptHealthy.some((k) => k.classId === 'app-academy-landing-http' && k.pid === 40404));
});

test('relative server/server.ts instances are disambiguated by pidfile (cms vs archify)', () => {
  // start.sh spawns both with cwd=app dir → IDENTICAL relative cmdlines.
  const cms = proc(37652, 500, '"node.exe" --import tsx server/server.ts', 1);
  const arch = proc(36848, 501, '"node.exe" --import tsx server/server.ts', 1);
  const s = snap([cms, arch], [37652, 36848], {
    '.runtime\\app-cms-api.pid': '37652',
    '.runtime\\app-archify-api.pid': '36848',
  });
  const { findings, keptHealthy } = analyzeProcesses(s, OPTS);
  assert.ok(!findings.some((f) => f.kind === 'duplicate-daemon'), 'not duplicates of each other');
  assert.ok(!findings.some((f) => f.kind === 'hung-oneshot'), 'classified, not hung one-shots');
  assert.ok(keptHealthy.some((k) => k.classId === 'cms-api' && k.pid === 37652));
  assert.ok(keptHealthy.some((k) => k.classId === 'archify-api' && k.pid === 36848));
});

test('relative vite.js with pidfile maps to its app class (analytics)', () => {
  const vite = proc(
    37532,
    900,
    '"node.exe" node_modules/vite/bin/vite.js --host 127.0.0.1 --port 5174',
    1,
  );
  const s = snap([vite], [37532], { '.runtime\\app-analytics-vite.pid': '37532' });
  const { findings, keptHealthy } = analyzeProcesses(s, OPTS);
  assert.ok(keptHealthy.some((k) => k.classId === 'gv-analytics-vite' && k.pid === 37532));
  assert.ok(!findings.some((f) => f.pid === 37532), 'kept healthy, no findings');
});

test('Gentle Music server is protected as an app daemon', () => {
  const music = proc(
    16180,
    892,
    `"node.exe" ${REPO}\\apps\\gv-music\\node_modules\\vite\\bin\\vite.js --host 127.0.0.1 --port 1420`,
    2,
  );
  const s = snap([music], [16180], { '.runtime\\app-gv-music-ui.pid': '16180' });

  const { findings, keptHealthy } = analyzeProcesses(s, OPTS);

  assert.ok(
    keptHealthy.some((k) => k.classId === 'gv-music-vite' && k.pid === 16180),
    'Gentle Music Vite server is classified and kept healthy',
  );
  assert.ok(!findings.some((f) => f.pid === 16180), 'Gentle Music server has no hygiene findings');
});

test('Gentle Music started via pnpm-exec shim path is still classified', () => {
  // Real cmdline shape produced by `pnpm exec vite` (pre-fix start.sh):
  // node "...apps\gv-music\node_modules\.bin\..\vite\bin\vite.js" --host ...
  const music = proc(
    32692,
    6472,
    `"node.exe" ${REPO}\\apps\\gv-music\\node_modules\\.bin\\\\..\\vite\\bin\\vite.js --host 127.0.0.1 --port 1420`,
    2,
  );
  const s = snap([music], [32692], { '.runtime\\app-gv-music-ui.pid': '32692' });

  const { findings, keptHealthy } = analyzeProcesses(s, OPTS);

  assert.ok(
    keptHealthy.some((k) => k.classId === 'gv-music-vite' && k.pid === 32692),
    'pnpm-shim cmdline is classified as gv-music-vite',
  );
  assert.ok(
    !findings.some((f) => f.pid === 32692),
    'pnpm-shim instance gets no hung-oneshot finding',
  );
});

// ─── Guard core.bare (BL-MW2IBHXM-777H) ──────────────────────────────────────

test('guardGitRepoConfig: repara core.bare=true en un repo bare y es idempotente', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gv-bare-guard-'));
  const g = (args: string[]) =>
    spawnSync('git', args, { cwd: dir, encoding: 'utf-8', windowsHide: true });
  const bareConfig = () =>
    spawnSync('git', ['--git-dir', dir, 'config', 'core.bare'], {
      cwd: dir,
      encoding: 'utf-8',
      windowsHide: true,
    });
  try {
    g(['init', '--bare']);
    assert.strictEqual(bareConfig().stdout.trim(), 'true');
    const logs: string[] = [];
    const first = guardGitRepoConfig(dir, (m) => logs.push(m));
    assert.strictEqual(first.flipped, true, 'debe reparar un repo bare');
    assert.strictEqual(bareConfig().stdout.trim(), 'false');
    assert.ok(logs[0].includes('REPARADO'), 'registra el incidente');
    // idempotente: segunda pasada no flipsea
    const second = guardGitRepoConfig(dir, (m) => logs.push(m));
    assert.strictEqual(second.flipped, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('guardGitRepoConfig: repo normal no se toca', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gv-normal-guard-'));
  const g = (args: string[]) =>
    spawnSync('git', args, { cwd: dir, encoding: 'utf-8', windowsHide: true });
  try {
    g(['init']);
    g(['config', 'user.email', 't@t.local']);
    g(['config', 'user.name', 'T']);
    const r = guardGitRepoConfig(dir, () => {});
    assert.strictEqual(r.flipped, false);
    assert.strictEqual(g(['config', 'core.bare']).stdout.trim(), 'false');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ─── Clasificacion GENERICA de servidor de app (2026-11-06) ──────────────────

test('servidor de app sin pidfile NO se marca como hung-oneshot', () => {
  // Medido: 11 servidores legitimos (alexandria, academy-portal, voice-studio,
  // design-gallery, ...) caian como `hung-oneshot` -> FAIL permanente del gate.
  const api = proc(
    34084,
    111,
    `"node.exe" --import tsx ${REPO}\\apps\\alexandria\\server\\index.ts`,
    2.0,
  );
  const vite = proc(
    34748,
    112,
    `"node.exe" ${REPO}\\apps\\alexandria\\node_modules\\vite\\bin\\vite.js --host 127.0.0.1 --port 5180`,
    2.0,
  );
  const s = snap([api, vite], [34084, 34748, 111, 112]);
  const { findings, keptHealthy } = analyzeProcesses(s, OPTS);
  assert.ok(
    !findings.some((f) => f.kind === 'hung-oneshot'),
    'un servidor de app no es un one-shot colgado',
  );
  assert.ok(
    keptHealthy.some((k) => k.classId === 'app-server:alexandria:api' && k.pid === 34084),
    'la API de la app queda registrada como sana',
  );
  assert.ok(
    keptHealthy.some((k) => k.classId === 'app-server:alexandria:vite' && k.pid === 34748),
    'el Vite de la app queda registrado como sano',
  );
});

test('el servidor estatico se clasifica por app y puerto', () => {
  const a = proc(
    38764,
    111,
    `"node.exe" ${REPO}\\tools\\serve-static.mjs 8097 ${REPO}\\apps\\design-gallery`,
    2.0,
  );
  const b = proc(
    8212,
    111,
    `"node.exe" ${REPO}\\tools\\serve-static.mjs 4188 ${REPO}\\apps\\corporate-web\\.runtime`,
    0.4,
  );
  const s = snap([a, b], [38764, 8212, 111]);
  const { findings, keptHealthy } = analyzeProcesses(s, OPTS);
  assert.ok(
    !findings.some((f) => f.kind === 'hung-oneshot'),
    'servidores estaticos no son one-shots',
  );
  assert.ok(
    keptHealthy.some((k) => k.classId === 'app-server:design-gallery:static:8097'),
    'el estatico de design-gallery se distingue por puerto',
  );
  assert.ok(
    keptHealthy.some((k) => k.classId === 'app-server:corporate-web:static:4188'),
    'el estatico de corporate-web NO se cuenta como duplicado del otro',
  );
});

test('CONTRATEST: un one-shot de app sigue siendo reapeable', () => {
  // La clasificacion generica NO debe tragarse los one-shots reales.
  const oneshot = proc(
    34084,
    999,
    `"node.exe" --import tsx ${REPO}\\apps\\alexandria\\scripts\\seed.ts`,
    2.0,
  );
  const s = snap([oneshot], [34084]);
  const { findings } = analyzeProcesses(s, OPTS);
  const hung = findings.filter((f) => f.kind === 'hung-oneshot');
  assert.strictEqual(hung.length, 1, 'un script de una sola vez sigue colgado');
  assert.strictEqual(hung[0].action, 'kill');
});

test('CONTRATEST: app con clase estatica NO la reclama la generica', () => {
  // gv-analytics tiene clase estatica + pidfile: la generica no debe tocarla.
  const vite = proc(
    35740,
    111,
    `"node.exe" ${REPO}\\apps\\gv-analytics\\node_modules\\vite\\bin\\vite.js --port 5173`,
    2.0,
  );
  const s = snap([vite], [35740, 111], { '.runtime\\app-analytics-vite.pid': '35740' });
  const { keptHealthy } = analyzeProcesses(s, OPTS);
  assert.ok(
    keptHealthy.some((k) => k.classId === 'gv-analytics-vite'),
    'la clase estatica de gv-analytics sigue mandando',
  );
  assert.ok(
    !keptHealthy.some((k) => k.classId.startsWith('app-server:')),
    'la clasificacion generica no reclama apps registradas',
  );
});

// ─── Servidores MCP stdio del repo (2026-11-06) ──────────────────────────────

test('servidor MCP stdio del repo con cliente vivo no es un hallazgo', () => {
  const mcp = proc(
    18904,
    24144,
    `"node.exe" --import tsx ${REPO}\\src\\integrations\\rea-cli.ts mcp`,
    6.9,
  );
  const s = snap([mcp], [18904, 24144]);
  const { findings } = analyzeProcesses(s, OPTS);
  assert.ok(
    !findings.some((f) => f.pid === 18904),
    'el MCP del repo con su cliente vivo no se reporta',
  );
});

test('CONTRATEST: servidor MCP stdio con cliente MUERTO si es un huerfano', () => {
  const mcp = proc(
    18904,
    24144,
    `"node.exe" --import tsx ${REPO}\\src\\integrations\\rea-cli.ts mcp`,
    6.9,
  );
  const s = snap([mcp], [18904]); // padre 24144 muerto
  const { findings } = analyzeProcesses(s, OPTS);
  const hung = findings.filter((f) => f.kind === 'hung-oneshot');
  assert.strictEqual(hung.length, 1, 'el MCP sin cliente es un huerfano real');
  assert.strictEqual(hung[0].action, 'kill');
});
