import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { compareSkillTrees, auditTools, evaluateToolAudit } from './tool-interoperability-audit.js';
import { selectedTargets } from './skill-sync.js';
test('only approved clients can be audited and synchronized', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'gv-approved-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  assert.throws(() => selectedTargets(['--sync', '--tools=other']));
  assert.throws(() => selectedTargets(['--tools', 'codex', '--tools', 'other']));
  const rows = auditTools(dir, dir, dir);
  assert.deepEqual(rows.map((t) => t.tool).sort(), [
    'Antigravity',
    'Codex',
    'GitHub Copilot',
    'MiniMax Code',
    'OpenCode',
  ]);
  assert.deepEqual(selectedTargets([]).sort(), [
    'antigravity',
    'codex',
    'copilot',
    'minimax',
    'opencode',
  ]);
  for (const value of ['other', 'codex,other', 'constructor', ''])
    assert.throws(() => selectedTargets(['--tools', value]));
  const pass = rows.map((t) => ({ ...t, status: 'PASS' as const }));
  assert.ok(evaluateToolAudit(pass).passed);
  assert.ok(!evaluateToolAudit(pass.slice(1)).passed);
  assert.ok(!evaluateToolAudit([...pass, pass[0]]).passed);
});
test('compareSkillTrees degrada con gracia ante un archivo que desaparece (race con sync)', () => {
  const source = mkdtempSync(join(tmpdir(), 'skill-src-'));
  const target = mkdtempSync(join(tmpdir(), 'skill-tgt-'));
  mkdirSync(join(source, 'skills'), { recursive: true });
  mkdirSync(join(target, 'skills'), { recursive: true });
  writeFileSync(join(source, 'skills', 'a.md'), 'contenido');
  writeFileSync(join(target, 'skills', 'a.md'), 'contenido');
  assert.equal(compareSkillTrees(source, target).fresh, true);

  // El audit crasheaba con ENOENT cuando tool-interoperability-sync reescribía
  // un archivo en pleno hashing durante el autostart (observado 2026-11-18 23:02).
  // Hoy cualquier desalineación entre árboles se clasifica (missing/unexpected/
  // unreadable/changed), no tumba el step lazy.
  rmSync(join(source, 'skills', 'a.md'));
  const comparison = compareSkillTrees(source, target);
  assert.equal(comparison.fresh, false);
  assert.ok(
    comparison.differences.some((d) => d.startsWith('unexpected:')),
    'archivo solo en target → unexpected',
  );
  assert.ok(
    comparison.differences.every((d) => /^(missing|unexpected|unreadable|changed):/.test(d)),
    'sin crash, siempre clasificado',
  );
});
