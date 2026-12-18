import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { exportStudy, studyStatus, studyQuality } from '../../src/tools/native-study-kit.js';
import { readJsonOrThrow } from '../../src/core/json-io.js';
import type { prepareStudy } from '../../src/tools/native-paired-study.js';

test('study kits isolate assignments, prompts and blind grading across runs', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'gv-kit-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = exportStudy(root);
  const original = readFileSync(join(dir, 'coordinator.json'), 'utf8');
  const empty = studyStatus(dir);
  assert.equal(empty.answers, 0);
  assert.equal(empty.pairs.pending, 36);
  assert.equal(empty.pairs.matched, 0);
  assert.ok(
    studyQuality(dir).repetitions.every(
      (r) => r.planned === 3 && r.timed === 0 && r.elapsedMs.A === null,
    ),
  );
  assert.equal(studyQuality(dir).matched, 0);
  assert.equal(readFileSync(join(dir, 'coordinator.json'), 'utf8'), original);
  assert.notEqual(exportStudy(root), dir);
  type Study = ReturnType<typeof prepareStudy>;
  const schedule = readJsonOrThrow<Study['schedule']>(join(dir, 'coordinator.json'));
  const reviewer = readJsonOrThrow<Pick<Study, 'grading' | 'rubric'>>(join(dir, 'reviewer.json'));
  assert.deepEqual(Object.keys(reviewer), ['grading', 'rubric']);
  assert.deepEqual(
    reviewer.grading.map((g) => g.blindId),
    schedule.map((s) => s.blindId).sort(),
  );
  for (const row of reviewer.grading) {
    assert.deepEqual(Object.keys(row), [
      'blindId',
      'id',
      'answer',
      'correct',
      'omissions',
      'verifiedSources',
      'outOfScope',
    ]);
  }
  assert.equal(readdirSync(join(dir, 'prompts')).length, reviewer.rubric.length);
  for (const { id } of reviewer.rubric) {
    const entry = readJsonOrThrow<object>(join(dir, 'prompts', id + '.json'));
    assert.deepEqual(Object.keys(entry), ['prompt']);
  }
});

test('blind pairs distinguish quality, missing metrics, unequal conditions and interrupted trials', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'gv-pairs-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = exportStudy(root);
  const coord = join(dir, 'coordinator.json'),
    review = join(dir, 'reviewer.json');
  type Study = ReturnType<typeof prepareStudy>;
  const rows = readJsonOrThrow<Study['schedule']>(coord);
  const sheet = readJsonOrThrow<Pick<Study, 'grading' | 'rubric'>>(review);
  const check = () => {
    writeFileSync(coord, JSON.stringify(rows));
    writeFileSync(review, JSON.stringify(sheet));
    return studyStatus(dir);
  };
  for (const r of rows)
    Object.assign(r, {
      effectiveModel: 'synthetic',
      effectiveEffort: r.variant,
      tools: r.variant === 'A' ? ['x', 'y'] : ['y', 'x'],
      budgetCut: false,
      elapsedMs: 1,
      freshInput: 1,
      cachedInput: 0,
      output: 1,
      cost: 0,
      retries: 0,
    });
  for (const g of sheet.grading.reverse())
    Object.assign(g, {
      answer: 'private answer',
      correct: false,
      omissions: 0,
      verifiedSources: 0,
      outOfScope: 0,
    });
  const full = check();
  assert.equal(full.matchedWithMetrics, 36);
  assert.doesNotMatch(JSON.stringify(full), /synthetic|private answer|blindId/);
  for (const row of rows) {
    const g = sheet.grading.find((x) => x.blindId === row.blindId)!;
    Object.assign(g, { correct: row.variant === 'B', omissions: row.variant === 'A' ? 2 : 0 });
  }
  const firstB = rows.find((r) => r.variant === 'B')!;
  Object.assign(
    sheet.grading.find((g) => g.blindId === firstB.blindId)!,
    { outOfScope: 1 },
  );
  check();
  const q = studyQuality(dir);
  assert.equal(q.A.omissions, 72);
  assert.equal(q.B.correct, 36);
  assert.equal(q.B.complete, 35);
  assert.equal(q.onlyB, 35);
  assert.equal(q.neither, 1);
  assert.deepEqual(q.incompleteOnBothSides, { [firstB.id]: 1 });
  assert.equal(q.metrics.cost.pairs, 36);
  assert.equal(q.metrics.cost.A, 0);
  for (const row of rows.filter((r) => r.id === 'C1')) {
    Object.assign(row, {
      elapsedMs: (row.variant === 'A' ? [0, 100, 50] : [30, 10, 90])[row.round - 1],
    });
  }
  check();
  const [first, second] = studyQuality(dir).repetitions;
  assert.deepEqual(first.timedOrder, ['AB', 'BA', 'AB']);
  assert.deepEqual(first.elapsedMs.A, { min: 0, median: 50, max: 100 });
  assert.deepEqual(first.elapsedMs.pairedAMinusB, { min: -40, median: -30, max: 90 });
  assert.equal(second.elapsedMs.A?.median, 1);
  rows[0].elapsedMs = null;
  check();
  const partialTimes = studyQuality(dir).repetitions[0];
  assert.equal(partialTimes.matched, 3);
  assert.equal(partialTimes.timed, 2);
  assert.deepEqual(partialTimes.timedOrder, ['BA', 'AB']);
  assert.equal(partialTimes.elapsedMs.B?.median, 50);
  assert.doesNotMatch(JSON.stringify(q), /synthetic|private answer|blindId/);
  rows[0].cost = null;
  Object.assign(rows[2], { tools: [] });
  Object.assign(rows[4], { budgetCut: true });
  rows[6].effectiveEffort = null;
  sheet.grading.find((g) => g.blindId === rows[8].blindId)!.correct = null;
  const partial = check();
  assert.equal(partial.matchedWithMetrics, 31);
  const compared = studyQuality(dir);
  assert.equal(compared.matched, 32);
  assert.equal(compared.A.omissions, 64);
  assert.equal(compared.metrics.cost.pairs, 31);
  assert.equal(compared.metrics.output.pairs, 32);
  assert.deepEqual(partial.pairs, {
    pending: 0,
    ungraded: 1,
    unknown: 1,
    cut: 1,
    mixedProfiles: 0,
    sameProfile: 0,
    differentTools: 1,
    matched: 32,
  });
  Object.assign(rows[0], { effectiveModel: 'drift' });
  assert.equal(check().pairs.matched, 0);
  assert.equal(studyQuality(dir).metrics.cost.A, null);
  sheet.grading[0].answer = null;
  assert.throws(check, /sin respuesta/);
  sheet.grading[0].blindId = sheet.grading[1].blindId;
  assert.throws(check, /duplicados/);
});

test('rejects cross-study grading, changed prompts and leaked assignments', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'gv-mix-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = exportStudy(root),
    other = exportStudy(root);
  const file = join(dir, 'reviewer.json');
  const sheet = readJsonOrThrow<Pick<ReturnType<typeof prepareStudy>, 'grading' | 'rubric'>>(file);
  writeFileSync(file, readFileSync(join(other, 'reviewer.json')));
  assert.throws(() => studyStatus(dir), /Asignación/);
  Object.assign(sheet.grading[0], { variant: 'A' });
  writeFileSync(file, JSON.stringify(sheet));
  assert.throws(() => studyStatus(dir), /Formato/);
  writeFileSync(join(other, 'prompts', 'C1.json'), JSON.stringify({ prompt: 'changed' }));
  assert.throws(() => studyStatus(other), /Consigna/);
});
