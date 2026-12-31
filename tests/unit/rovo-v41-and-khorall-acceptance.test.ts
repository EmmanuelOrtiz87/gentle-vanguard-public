import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  evaluateIsolationReceipt,
  evaluateKhorallAcceptance,
  runValidatorSelfTest,
} from '../../scripts/khorall/acceptance-pack.js';
import { buildHomologationScorecard } from '../../scripts/alexandria/homologation-scorecard.js';

const ROOT = process.cwd();

describe('Rovo v4.1 candidata modular y paquete de aceptación autónomo de Khorall', () => {
  it('Rovo v4.1 reduce >= 40 % el peso de v4 conservando 100 % de las invariantes canónicas', () => {
    const v4 = readFileSync(
      join(ROOT, 'docs/atlassian/rovo-alexandria/prompt/v4/behavior.md'),
      'utf8',
    );
    const v41 = readFileSync(
      join(ROOT, 'docs/atlassian/rovo-alexandria/prompt/v4.1/behavior.md'),
      'utf8',
    );
    const reduction = 1 - v41.length / v4.length;
    assert.ok(
      reduction >= 0.4,
      `v4.1 debe reducir al menos 40 % el tamaño de v4 (actual: ${(reduction * 100).toFixed(1)} %)`,
    );

    const requiredInvariants = [
      '<!-- BEGIN GENERATED alexandria-area-scope -->',
      '<!-- END GENERATED alexandria-area-scope -->',
      'AC1',
      'VERIFICAR',
      'DOCUMENTAR',
      'La falta de registro o un timeout no prueban que la operación no ocurrió',
      'Un aviso perdido tras aprobación no autoriza doble cobro',
      'STG` no fija la ruta ni certifica `PRD',
      'DETENER',
      'CONFLICTO',
      'SIN_CAMBIO',
      'REVISION_HUMANA',
      'PROPONER',
      'REVISAR ÁREA',
      'EXHAUSTIVA',
      'Traspaso a UpBuilding: revisar y publicar desde Khorall',
      'GSE',
      'diez',
      '## 1) Descripción',
      '## 2) Diagramas',
      '## 3) Servicios asociados',
      '## 4) Referentes asociados',
      '## 5) Tickets Jira',
      '## 6) Repo Bitbucket (análisis)',
      '## 7) Entornos (desarrollo / pruebas / producción)',
      '## 8) Información complementaria',
    ];
    for (const token of requiredInvariants) {
      assert.ok(v41.includes(token), `Falta invariante en Rovo v4.1: ${token}`);
    }
  });

  it('acceptance-pack de Khorall valida autoprueba local y detecta aislamiento limpio vs violado', () => {
    const selfTest = runValidatorSelfTest();
    assert.equal(selfTest.status, 'PASS');

    const cleanIso = evaluateIsolationReceipt({
      trace: 'traza-ok-01',
      date: '2026-12-29',
      member: 'documentacion',
      delegationCalls: 1,
      artifactsCreated: 0,
      toolsInvoked: [],
      completeHeaderAndText: true,
    });
    assert.equal(cleanIso.status, 'PASS');

    const leakedIso = evaluateIsolationReceipt({
      trace: 'traza-fuga-02',
      date: '2026-12-29',
      member: 'documentacion',
      delegationCalls: 1,
      artifactsCreated: 1,
      toolsInvoked: ['search_knowledge', 'save_artifact'],
      completeHeaderAndText: true,
    });
    assert.equal(leakedIso.status, 'FAIL');
    assert.match(leakedIso.detail, /search_knowledge/);
    assert.match(leakedIso.detail, /artefactos creados: 1/);

    const pending = evaluateKhorallAcceptance();
    assert.equal(pending.readyForPilot, false);
    assert.equal(
      pending.checks.find((c) => c.gate === 'khorall-validator-standalone')?.status,
      'PASS',
    );
    assert.equal(pending.checks.find((c) => c.gate === 'khorall-mcp-access')?.status, 'PENDING');
  });

  it('homologation-scorecard certifica 100 % PASS y cero cross-imports entre productos', () => {
    const scorecard = buildHomologationScorecard(ROOT);
    assert.equal(scorecard.allPass, true);
    assert.ok(scorecard.v41ReductionPct >= 40);
    assert.equal(scorecard.rows.length, 7);
    assert.ok(
      scorecard.rows.every((r) => r.censor !== 'FAIL' && r.khorall !== 'FAIL' && r.rovo !== 'FAIL'),
    );
  });
});
