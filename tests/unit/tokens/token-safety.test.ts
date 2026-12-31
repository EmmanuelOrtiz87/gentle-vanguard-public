import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import {
  auditCodexTokenSafety,
  antigravityEffectiveness,
  antigravityObservation,
  copilotEffectiveness,
  codexConfigParity,
  repoTrustedInHostConfig,
  auditMinimaxTokenSafety,
  auditOpencodeTokenSafety,
  latestCodexWorkspace,
  minimaxEffectiveness,
  opencodeEffectiveness,
  parseMinimaxConfig,
  workspaceMatchesRoot,
} from '../../../src/tokens/token-safety.js';

function withFixture(name: string, content: string, run: (path: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), 'gv-token-safety-'));
  try {
    const path = join(dir, name);
    writeFileSync(path, content);
    run(path);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('codex: perfil seguro y perfil sin límites', () => {
  const safe = [
    'model = "gpt-6.1-sol"',
    'model_context_window = 272000',
    'model_auto_compact_token_limit = 180000',
    'project_doc_max_bytes = 32768',
    '[projects."C:/repo"]',
    'trust_level = "trusted"',
  ].join('\n');
  withFixture('config.toml', safe, (path) => {
    assert.equal(auditCodexTokenSafety(path).status, 'PASS');
  });
  const unsafe = 'model = "x"\n[projects.x]\ntrust_level = "trusted"\n';
  withFixture('config.toml', unsafe, (path) => {
    const report = auditCodexTokenSafety(path);
    assert.equal(report.status, 'WARN');
    assert.ok(report.checks.some((check) => check.includes('model_context_window')));
  });
});

test('codex: config ausente -> WARN (no puede pasar silencioso)', () => {
  assert.equal(auditCodexTokenSafety(join(tmpdir(), 'gv-no-existe-codex.toml')).status, 'WARN');
});

test('minimax: cada modelo necesita limit.context; la opción 1M se reporta', () => {
  const config = [
    'provider:',
    '  minimax:',
    '    models:',
    '      MiniMax-M3:',
    '        limit:',
    '          context: 512000',
    '          output: 128000',
    '        contextWindowOptions:',
    '          - 512000',
    '          - 1000000',
    '      MiniMax-M2:',
    '        name: M2',
  ].join('\n');
  const profile = parseMinimaxConfig(config);
  assert.equal(profile.models, 2);
  assert.equal(profile.missingContext, 1);
  assert.equal(profile.oneMillionOption, true);
  withFixture('config.yaml', config, (path) => {
    const report = auditMinimaxTokenSafety(path);
    assert.equal(report.status, 'WARN');
    assert.ok(report.notes.some((note) => note.includes('higher_usage')));
  });
});

test('opencode: canon del repo exige compaction auto+prune', () => {
  const safe = JSON.stringify({ compaction: { auto: true, prune: true } });
  withFixture('opencode.json', safe, (path) => {
    assert.equal(auditOpencodeTokenSafety(path).status, 'PASS');
  });
  const unsafe = JSON.stringify({ compaction: { auto: true } });
  withFixture('opencode.json', unsafe, (path) => {
    const report = auditOpencodeTokenSafety(path);
    assert.equal(report.status, 'WARN');
    assert.ok(report.checks.some((check) => check.includes('prune')));
  });
});

// ─── Efectividad de sesión (config aplicada, no solo presente) ────────────────

test('workspaceMatchesRoot: igualdad, subdirectorio, backslash y mayúsculas', () => {
  assert.equal(
    workspaceMatchesRoot(
      'C:/Workspace_local/gentle-vanguard',
      'C:/Workspace_local/gentle-vanguard',
    ),
    true,
  );
  const bs = String.fromCharCode(92);
  assert.equal(
    workspaceMatchesRoot(
      `C:${bs}Workspace_local${bs}gentle-vanguard${bs}apps`,
      'C:/Workspace_local/gentle-vanguard',
    ),
    true,
  );
  assert.equal(
    workspaceMatchesRoot(
      'C:/Workspace_local/gentle-vanguard',
      'C:/Workspace_local/gentle-vanguard/apps',
    ),
    true,
  );
  assert.equal(
    workspaceMatchesRoot('C:/Users/emman/Documents/Codex', 'C:/Workspace_local/gentle-vanguard'),
    false,
  );
  assert.equal(
    workspaceMatchesRoot(
      'C:/Workspace_local/gentle-vanguard-other',
      'C:/Workspace_local/gentle-vanguard',
    ),
    false,
  );
  assert.equal(workspaceMatchesRoot(null, 'C:/x'), false);
});

test('codex effectiveness: lee session_meta.cwd del rollout más reciente (archived incluido)', () => {
  const home = mkdtempSync(join(tmpdir(), 'gv-codex-home-'));
  try {
    const dir = join(home, '.codex', 'archived_sessions');
    mkdirSync(dir, { recursive: true });
    const meta = JSON.stringify({
      type: 'session_meta',
      payload: { cwd: 'C:/Workspace_local/gentle-vanguard' },
    });
    writeFileSync(
      join(dir, 'rollout-2026-11-17T07-55-12-01a1e925-82e7-7e83-846d-5fa4747c4e39.jsonl'),
      `${meta}\n`,
    );
    assert.equal(latestCodexWorkspace(home), 'C:/Workspace_local/gentle-vanguard');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

function withSqlite(
  schema: string,
  rows: (db: Database.Database) => void,
  run: (path: string) => void,
): void {
  const dir = mkdtempSync(join(tmpdir(), 'gv-effect-db-'));
  try {
    const path = join(dir, 'state.sqlite');
    const db = new Database(path);
    db.exec(schema);
    rows(db);
    db.close();
    run(path);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('Antigravity decodifica la URI local del hilo principal y descarta subagentes', () => {
  withSqlite(
    'CREATE TABLE conversation_summaries (workspace_uris TEXT, nesting_depth INTEGER, last_modified_time TEXT)',
    (db) => {
      const insert = db.prepare('INSERT INTO conversation_summaries VALUES (?, ?, ?)');
      insert.run('["file:///c%3A/Mi%20repo"]', 0, '2026-10-02 10:30:00.1234567+00:00');
      insert.run('["file:///c:/otro"]', 0, '2026-10-01');
      insert.run('["file:///c:/otro"]', 1, '2026-10-03');
    },
    (path) => {
      const report = antigravityEffectiveness('C:/Mi repo', path);
      assert.equal(
        antigravityObservation('C:/Mi repo', path).lastModified,
        '2026-10-02T10:30:00.123Z',
      );
      assert.equal(report.status, 'applied');
      assert.match(report.detail, /2026-10-02/);
    },
  );
});

test('Antigravity no sustituye evidencia ambigua, remota o inválida por otra anterior', () => {
  for (const value of [
    'bad',
    '["file:///a","file:///b"]',
    '["https://example.org"]',
    '["file:///bad%"]',
  ]) {
    withSqlite(
      'CREATE TABLE conversation_summaries (workspace_uris TEXT, nesting_depth INTEGER, last_modified_time TEXT)',
      (db) => {
        const insert = db.prepare('INSERT INTO conversation_summaries VALUES (?, 0, ?)');
        insert.run('["file:///a"]', '1');
        insert.run(value, '2');
      },
      (path) => assert.equal(antigravityEffectiveness('/a', path).status, 'unknown'),
    );
  }
});

test('Copilot informa la última carpeta aunque haya otra anterior dentro del proyecto', () => {
  withSqlite(
    'CREATE TABLE sessions (cwd TEXT, updated_at TEXT)',
    (db) => db.exec("INSERT INTO sessions VALUES ('C:/otro','2'), ('C:/repo','1')"),
    (path) => {
      assert.equal(copilotEffectiveness('C:/repo', path).status, 'not-applied');
      assert.equal(antigravityEffectiveness('C:/repo', path).status, 'unknown');
    },
  );
});

test('opencode effectiveness: aplica solo si la última sesión es del repo', () => {
  withSqlite(
    'CREATE TABLE session (id TEXT, directory TEXT, time_updated INTEGER);',
    (db) => {
      db.prepare('INSERT INTO session VALUES (?,?,?)').run(
        'old',
        'C:/Workspace_local/gentle-vanguard',
        1,
      );
      db.prepare('INSERT INTO session VALUES (?,?,?)').run('new', 'C:/other/project', 2);
    },
    (path) => {
      const report = opencodeEffectiveness('C:/Workspace_local/gentle-vanguard', path);
      assert.equal(report.status, 'not-applied');
      assert.equal(report.severity, 'warn');
      assert.equal(report.workspace, 'C:/other/project');
    },
  );
});

test('minimax effectiveness: workspace de la última sesión/tarea', () => {
  withSqlite(
    'CREATE TABLE local_runtime_sessions (session_id TEXT, workspace_dir TEXT, project_workspace_dir TEXT, updated_at_ms INTEGER);',
    (db) => {
      db.prepare('INSERT INTO local_runtime_sessions VALUES (?,?,?,?)').run(
        's1',
        '',
        'C:/Workspace_local/gentle-vanguard',
        10,
      );
    },
    (path) => {
      assert.equal(
        minimaxEffectiveness('C:/Workspace_local/gentle-vanguard', path).status,
        'applied',
      );
    },
  );
});

test('codex parity: repo y host coinciden en las claves de seguridad', () => {
  const repo = [
    'model = "gpt-6.1-sol"',
    'model_context_window = 272000',
    'model_auto_compact_token_limit = 180000',
    '[windows]',
    'sandbox = "unelevated"',
  ].join('\n');
  const host = [
    'model = "gpt-6.1-sol"',
    'model_context_window = 272000',
    'model_auto_compact_token_limit = 180000',
    '[windows]',
    'sandbox = "elevated"',
  ].join('\n');
  const parity = codexConfigParity(repo, host, 'C:\Workspace_local\gentle-vanguard');
  assert.equal(parity.hostPresent, true);
  assert.deepEqual(parity.conflicts, [], 'sandbox del host no cuenta: es host-owned');
});

test('codex parity: una divergencia en compactación se reporta como conflicto', () => {
  const repo = 'model_context_window = 272000\nmodel_auto_compact_token_limit = 180000';
  const host = 'model_context_window = 272000\nmodel_auto_compact_token_limit = 260000';
  const parity = codexConfigParity(repo, host, 'C:\repo');
  assert.deepEqual(parity.conflicts, [
    { key: 'model_auto_compact_token_limit', repo: 180000, host: 260000 },
  ]);
});

test('codex parity: sin config de host no se puede afirmar nada', () => {
  const parity = codexConfigParity('model_context_window = 272000', null, 'C:\repo');
  assert.equal(parity.hostPresent, false);
  assert.equal(parity.repoTrusted, null);
});

test('trust del repo en el host: case-insensitive y sin barra final', () => {
  const host = [
    "[projects.'c:/workspace_local/gentle-vanguard']",
    'trust_level = "trusted"',
    "[projects.'c:/otro']",
    'trust_level = "untrusted"',
  ].join('\n');
  assert.equal(repoTrustedInHostConfig(host, 'C:/Workspace_local/gentle-vanguard/'), true);
  assert.equal(repoTrustedInHostConfig(host, 'C:/Workspace_local/otro-repo'), false);
});
