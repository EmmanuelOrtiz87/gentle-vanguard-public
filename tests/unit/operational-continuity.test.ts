import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  getDefaultDomain,
  getDomainTemplate,
  getDomainsBySkill,
  listDomainTemplates,
} from '../../src/sdd/domain-templates.js';

test('each domain is reachable by its declared skills and has a stable id', () => {
  const domains = listDomainTemplates();
  assert.equal(getDefaultDomain().id, 'developer-copilot');
  assert.ok(domains.some((d) => d.id === 'incident-commander'));
  assert.equal(new Set(domains.map((d) => d.id)).size, domains.length);
  for (const d of domains) {
    assert.equal(getDomainTemplate(d.id), d);
    assert.ok(d.skills.length);
    for (const skill of d.skills)
      assert.deepEqual(
        getDomainsBySkill(skill),
        domains.filter((x) => x.skills.includes(skill)),
      );
  }
  assert.deepEqual(getDomainsBySkill('absent-skill'), []);
});

test('local operational stores in a disposable session', async (t) => {
  const cwd = process.cwd();
  const root = mkdtempSync(join(tmpdir(), 'gv-operations-'));
  // These modules capture cwd at import. Isolate the asynchronous audit transport too.
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (specifier === './event-sourcing-api.js')
        return {
          shortCircuit: true,
          url: 'data:text/javascript,export function appendEventFireAndForget(){}',
        };
      return next(specifier, context);
    },
  });
  t.after(() => {
    hooks.deregister();
    process.chdir(cwd);
    rmSync(root, { recursive: true, force: true });
  });
  process.chdir(root);

  await t.test('temporary files retain identity and authorization across reloads', async () => {
    const files = await import('../../src/tools/temp-file-registry.js');

    assert.equal(files.integrateEntry('missing', 'docs'), null);
    const file = 'receipt.md';
    writeFileSync(file, 'receipt');
    assert.equal(files.addEntry(file).status, 'temporary');
    files.addEntry(join(root, file));
    assert.equal(files.listEntries().length, 1);
    assert.equal(files.authorizeEntry(file, 'audit')?.authorized_by_user, true);
    assert.equal(files.listEntries('authorized-pending').length, 1);
    assert.equal(files.integrateEntry(file, 'docs')?.status, 'permanent');
    assert.equal(files.getEntry(file)?.integrated_into, 'docs');
    assert.equal(files.pruneRegistry(30, true).removed, 0);
    assert.equal(files.listEntries().length, 1);
  });

  await t.test('objectives preserve focus, bounds, blocks and deferrals', async () => {
    const o = await import('../../src/tools/user-operating-context.js');
    const a = await o.createObjective('Continuidad', 'Prueba', 'weekly', 15);
    const b = await o.createObjective('Reserva', 'Prueba', 'monthly', 0);
    const c = await o.createObjective('Entrega', 'Prueba', 'weekly', 5);
    assert.equal(a.priority, 10);
    assert.equal(b.priority, 1);
    await o.setCurrentFocus(a.id);
    assert.equal(o.getContextSummary().currentFocus, a.id);
    await o.updateObjectiveProgress(a.id, -1);
    assert.equal(o.listObjectives().find((x) => x.id === a.id)?.progress, 0);
    await o.updateObjectiveProgress(a.id, 110);
    assert.equal(o.listObjectives('completed', 'weekly')[0].progress, 100);
    await o.blockObjective(b.id, 'Acceso', 'Permiso');
    await o.deferObjective(c.id, '2030-02-01', 'Dependencia');
    await o.addDoNotRepeat('poda');
    await o.addDoNotRepeat('poda');
    await o.recordPattern('retención', 'inventario');
    await o.updatePreferences({ preferredLanguage: 'es' });
    await o.setCurrentFocus(null);
    assert.deepEqual(o.getContextSummary(), {
      activeObjectives: 0,
      blocked: 1,
      deferred: 1,
      currentFocus: undefined,
      doNotRepeatCount: 1,
      patternsCount: 1,
    });
    assert.match(o.generateWeeklyReport(), /Acceso .*Permiso/);
    await assert.rejects(o.updateObjectiveProgress('absent', 1), /not found/);
  });

  await t.test('decisions link alternatives, scheduled reviews and agreement history', async () => {
    const d = await import('../../src/tools/decisions-log.js');
    const decision = await d.logDecision({
      title: 'Inventario',
      description: 'Copias',
      type: 'process',
      rationale: 'Continuidad',
      context: 'Local',
      alternatives: ['Eliminar', 'Conservar'].map((description) => ({
        description,
        pros: [],
        cons: [],
      })),
      selectedAlternativeIndex: 1,
      stakeholders: [],
      consequences: [],
      reversible: true,
      tags: ['audit'],
      reviewInDays: 1,
    });
    assert.equal(decision.selectedAlternativeId, decision.alternatives[1].id);
    assert.equal(d.searchDecisions('INVENTARIO', 'process')[0].id, decision.id);
    assert.deepEqual(d.searchDecisions('', 'technical'), []);
    assert.equal(d.getPendingReviews()[0].decisionId, decision.id);
    assert.deepEqual(d.getOverdueReviews(), []);
    await d.completeReview(decision.id, 'confirmed', 'OK');
    assert.deepEqual(d.getPendingReviews(), []);
    await assert.rejects(d.completeReview(decision.id, 'confirmed', 'OK'), /No pending/);
    await d.scheduleReview(decision.id, 2);
    await d.completeReview(decision.id, 'reverted', 'Cambio');
    assert.equal(d.getDecisionById(decision.id)?.status, 'reverted');
    const agreement = await d.createAgreement({
      title: 'Control',
      description: 'Estado',
      triggerType: 'manual',
      triggerCondition: 'Inicio',
      action: 'Informar',
      actionType: 'log_only',
    });
    await d.executeAgreement(agreement.id, 'OK');
    assert.equal(d.listAgreements()[0].executedCount, 1);
    assert.match(d.generateDecisionsReport(), /Control/);
    await d.disableAgreement(agreement.id);
    assert.deepEqual(d.listAgreements(), []);
    assert.equal(d.listAgreements(false)[0].active, false);
    await assert.rejects(d.disableAgreement('absent'), /not found/);
  });

  await t.test('review separates risk profiles and reports unbounded network calls', async () => {
    const r = await import('../../src/review/review-lenses.js');
    assert.deepEqual(r.selectLenses('low'), ['maintainability']);
    const lenses = r.selectLenses('critical');
    assert.equal(lenses.length, 4);
    writeFileSync('sample.ts', 'export const load = () => fetch(url);');
    writeFileSync('ignored.txt', 'fetch(url)');
    assert.deepEqual(r.reviewWithLens('absent.ts', 'security'), []);
    const reviews = r.reviewTarget('.', lenses, 'critical');
    assert.equal(reviews.length, 4);
    for (const review of reviews) {
      assert.equal(review.summary.total, review.findings.length);
      if (review.lens === 'reliability' || review.lens === 'resilience')
        assert.ok(review.summary.warning > 0);
    }
    writeFileSync('sample.ts', 'export const load = () => retry(() => fetch(url, {signal}));');
    assert.equal(
      r.reviewWithLens('sample.ts', 'reliability').filter((f) => f.severity === 'warning').length,
      0,
    );
  });
});
