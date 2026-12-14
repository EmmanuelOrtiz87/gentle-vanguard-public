import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  buildReviewedReport,
  REVIEW_INPUTS,
} from '../../src/atlassian/reports/ott-confluence/build-reviewed-report.js';

function fixture() {
  const dataDir = mkdtempSync(join(tmpdir(), 'ott-reviewed-'));
  const counts = { d30: 0, d90: 0, y1: 0, all: 0, open: 0 };
  const pages = [{ id: '42', title: 'Buyflow example', lastModified: '2026-12-01T12:00:00Z' }];
  const inputs: Record<string, unknown> = {
    'pages.json': pages,
    'dgobackend-pages.json': [],
    'ts-pages.json': [],
    'design-pages.json': [],
    'incident-totals.json': counts,
    'incidents-by-system-field.json': { counts: {} },
    'incidents.json': Object.fromEntries(
      ['payments', 'playback', 'buyflow', 'kuiper'].map((key) => [key, counts]),
    ),
    'report-extra.json': { weeks: [], prio30: {}, samples: {} },
    'tree-level2.json': [],
    'analytics-probe.json': {},
  };
  const context = JSON.parse(
    readFileSync('docs/atlassian/reviews/2026-12-02/context.json', 'utf8'),
  );
  context.dataHashes = Object.fromEntries(
    REVIEW_INPUTS.map((name) => {
      const text = JSON.stringify(inputs[name]);
      writeFileSync(join(dataDir, name), text);
      return [name, createHash('sha256').update(text).digest('hex')];
    }),
  );
  const contextFile = join(dataDir, 'context.json');
  writeFileSync(contextFile, JSON.stringify(context));
  return { dataDir, contextFile, context, date: '2026-12-02', outDir: join(dataDir, 'out') };
}

test('native reviewed report uses input counts, preserves 7+2 structure and rebuilds deterministically', async () => {
  const f = fixture();
  const first = await buildReviewedReport(f);
  assert.equal(first.pages, 1, 'fixture data replaces production counts');
  const html = readFileSync(first.htmlPath, 'utf8');
  assert.equal((html.match(/id="s[1-7]"/g) || []).length, 7);
  assert.equal((html.match(/id="a[12]"/g) || []).length, 2);
  assert.ok(html.includes('Backend y BSS'));
  assert.ok(html.includes('2.9 Conocimiento adicional'));
  assert.ok(!html.includes('11.738'), 'no fixed current-page count');
  await buildReviewedReport(f);
  assert.equal(readFileSync(first.htmlPath, 'utf8'), html);
  const inventory = JSON.parse(
    readFileSync(join(f.outDir, 'OTT-CONFLUENCE-INVENTARIO-2026-12-02.json'), 'utf8'),
  );
  assert.equal(inventory.areaCoverage.length, 453);
  const kuiper = inventory.catalog.find((item: { key: string }) => item.key === 'Kuiper');
  assert.equal(kuiper.documentedProduction.date, '2026-11-19');
  assert.deepEqual(kuiper.documentedProduction.sourceIds, ['6144589845', '6143868952']);
  assert.ok(kuiper.documentedProduction.status.includes('Argentina Beta'));
  const buyflow = inventory.catalog.find(
    (item: { key: string }) => item.key === 'Buyflow / Buyflow 2.0',
  );
  assert.equal(buyflow.documentedProduction, null, 'Kuiper evidence does not certify Buyflow OTT');
  assert.equal(
    inventory.areaCoverage.filter((row: { generationScope: string }) =>
      row.generationScope.startsWith('Permitida'),
    ).length,
    270,
  );
});

test('different date, missing hash or changed extraction refuses before creating artifacts', async () => {
  const f = fixture();
  await assert.rejects(() => buildReviewedReport({ ...f, date: '2026-12-03' }), /date/);
  const hash = f.context.dataHashes['pages.json'];
  delete f.context.dataHashes['pages.json'];
  writeFileSync(f.contextFile, JSON.stringify(f.context));
  await assert.rejects(() => buildReviewedReport(f), /Missing report input hash/);
  f.context.dataHashes['pages.json'] = hash;
  writeFileSync(f.contextFile, JSON.stringify(f.context));
  writeFileSync(join(f.dataDir, 'pages.json'), '[]');
  await assert.rejects(() => buildReviewedReport(f), /hash mismatch/);
  assert.equal(existsSync(f.outDir), false);
});
