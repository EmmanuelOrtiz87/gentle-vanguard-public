import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import Database from 'better-sqlite3';
import * as library from '../../src/knowledge/experience-library.js';
import * as doctor from '../../src/tools/codex-assets-doctor.js';

test('recovery and diagnostic evidence use disposable storage', async (t) => {
  const cwd = process.cwd();
  const root = mkdtempSync(join(tmpdir(), 'gv-recovery-'));
  t.after(() => {
    process.chdir(cwd);
    rmSync(root, { recursive: true, force: true });
  });
  process.chdir(root);
  await t.test('experience deduplication respects task boundaries and rejects boilerplate', (t) => {
    const db = new Database(':memory:');
    t.after(() => db.close());
    const entry: library.ExperienceEntry = {
      topicKey: 'ops/retention',
      domain: 'continuity',
      cue: 'Cuando el inventario de inicio cambia después de una captura automática.',
      lesson: 'Cotejar los manifiestos de ambas capturas antes de retirar las copias.',
      evidence: 'En la prueba aislada quedaron disponibles todos los archivos originales.',
      confidence: 'medium',
    };
    for (const bad of [{ lesson: entry.cue }, { evidence: '' }, { cue: 'breve' }, { domain: '' }]) {
      assert.throws(
        () => library.addExperience(db, { ...entry, ...bad }),
        library.IncompleteExperienceError,
      );
    }
    assert.throws(() => library.assertTopicKey('unregistered/item'));
    assert.throws(() => library.assertTopicKey('invalid'));
    const first = library.addExperience(db, entry);
    const second = library.addExperience(db, { ...entry, confidence: 'high' });
    assert.equal(second.id, first.id);
    library.addExperience(db, { ...entry, taskId: 'different' });
    assert.equal(library.countExperiences(db), 2);
    assert.deepEqual(library.listDomains(db), ['continuity']);
    const items = library.listExperiences(db, { topicKey: entry.topicKey, domain: entry.domain });
    assert.equal(items.length, 2);
    assert.equal(items.find((x) => x.id === first.id)?.confidence, 'high');
    assert.equal(library.listExperiences(db, { limit: 1 }).length, 1);
    const index = library.writeDomainIndex(entry.domain, items, root);
    assert.ok(readFileSync(index, 'utf8').includes(entry.topicKey));
  });
  await t.test('host diagnostics distinguish missing policy from optional global overrides', () => {
    assert.equal(doctor.auditConfig('missing', 'global').problems.length, 0);
    assert.ok(doctor.auditConfig('missing', 'repo').problems.length);
    writeFileSync('synthetic.toml', 'model = "synthetic"\nmodel_context_window = 500000\n');
    const report = doctor.auditConfig('synthetic.toml', 'repo', ['different']);
    assert.ok(report.problems.some((x) => x.includes('synthetic')));
    assert.ok(report.warnings.some((x) => x.includes('500000')));
    assert.ok(
      !doctor
        .auditConfig('synthetic.toml', 'repo', ['synthetic'])
        .problems.some((x) => x.includes('models_cache')),
    );
    assert.deepEqual(doctor.readKnownModels('absent.json'), []);
  });
  await t.test('stale writes and invalid transitions leave state unchanged', async () => {
    const state = await import('../../src/tools/compact-state.js');
    const tx = state.createTransaction({ scope: 'synthetic', type: 'manual', quiet: true });
    assert.equal(state.rollbackTransaction(tx.id, 'empty', true).success, false);
    assert.equal(state.transitionPhase(tx.id, 'approved', 'skip').success, false);
    const token = tx.phaseHistory[0].casToken;
    assert.ok(
      state.transitionPhase(tx.id, 'judges_started', 'review', {
        expectedCasToken: token,
        quiet: true,
      }).success,
    );
    assert.match(
      state.transitionPhase(tx.id, 'verdict_ready', 'stale', { expectedCasToken: token }).error ??
        '',
      /CAS/,
    );
    assert.equal(state.getTransaction(tx.id)?.phase, 'judges_started');
    assert.equal(state.queryTransactions({ scope: 'synthetic', phase: 'failed' }).length, 0);
    assert.ok(state.rollbackTransaction(tx.id, 'recovery', true).success);
    assert.equal(state.getTransaction(tx.id)?.phase, 'rolled_back');
    assert.match(state.rollbackTransaction(tx.id, 'replay', true).error ?? '', /CAS/);
    assert.equal(state.getTransaction(tx.id)?.phaseHistory.length, 3);
  });
  await t.test('a finding must pass verification before closure', async () => {
    const ledger = await import('../../src/review/findings-ledger.js');
    const finding = ledger.createFinding({
      source: 'synthetic',
      lens: 'reliability',
      severity: 'critical',
      title: 'Continuidad',
      description: 'Recibo ausente',
      quiet: true,
    });
    assert.equal(ledger.transitionFinding(finding.id, 'close', 'skip', true).success, false);
    assert.equal(ledger.queryFindings({ severity: 'critical', state: 'open' }).length, 1);
    for (const state of ['triage', 'fix', 'verify', 'fix', 'verify', 'close'] as const) {
      assert.ok(ledger.transitionFinding(finding.id, state, 'prueba', true).success);
    }
    assert.equal(ledger.getFinding(finding.id)?.state, 'close');
    assert.equal(ledger.generateReport().byState.close, 1);
    assert.equal(ledger.transitionFinding(finding.id, 'fix', 'late', true).success, false);
  });
  await t.test(
    'timeouts propagate errors, preserve PID ownership and acknowledge alerts once',
    async () => {
      const m = await import('../../src/core/timeout-monitor.js');
      const file = join(root, 'monitor.pid');
      m.writeDaemonPidFile(file, 123);
      m.removeDaemonPidFile(file, 124);
      assert.ok(existsSync(file));
      m.removeDaemonPidFile(file, 123);
      assert.ok(!existsSync(file));
      assert.equal(await m.trackAsync('ok', 'test', Promise.resolve(42), 60000), 42);
      await assert.rejects(
        m.trackAsync('fail', 'test', Promise.reject(new Error('sample')), 60000),
        /sample/,
      );
      assert.equal(m.getExecutions('fail')[0].success, false);
      m.reportTimeoutViolation('sample', 'test', 301, 100);
      assert.equal(m.getViolations('test').length, 1);
      assert.equal(m.getPerformanceMetrics().totalExecutions, 3);
      const alert = m.getActiveAlerts()[0];
      assert.equal(alert.severity, 'critical');
      assert.ok(m.acknowledgeAlert(alert.id));
      assert.equal(m.acknowledgeAllAlerts(), 0);
      assert.equal(m.getActiveAlerts().length, 0);
    },
  );
});
