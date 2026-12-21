import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  buildDiagramHtml,
  buildRepoCoverHtml,
  checkVisualFreshness,
  loadBrandAssets,
  sha256Text,
  type GvDiagramSpec,
  type RepoCoverSpec,
} from './doc-visual-studio.js';

describe('doc-visual-studio', () => {
  it('loads official TOKENS-v2.json', () => {
    const brand = loadBrandAssets(process.cwd());
    assert.equal(brand.tokens.color.background.base.$value, '#0B1020');
    assert.equal(brand.tokens.color.accent.cyan.$value, '#06B6D4');
    assert.equal(brand.tokens.color.accent.purple.$value, '#8B5CF6');
  });

  it('builds escaped HTML plates for architecture, sequence, and pipeline specs', () => {
    const brand = loadBrandAssets(process.cwd());

    const archSpec: GvDiagramSpec = {
      id: 'arch-demo',
      kind: 'architecture',
      title: 'Arquitectura <Segura>',
      subtitle: 'Capas oficiales',
      category: 'ARQUITECTURA',
      version: 'v4.10.0',
      layers: [
        {
          id: 'l1',
          label: 'Capa 1',
          accent: 'cyan',
          nodes: [{ id: 'n1', title: 'Core', subtitle: 'Motor', badge: 'OK' }],
        },
      ],
      flows: [{ from: 'Core', to: 'DB', label: 'SQLite WAL' }],
    };
    const archHtml = buildDiagramHtml(
      archSpec,
      'docs/assets/diagrams/arch-demo.gv-diagram.json',
      brand,
    );
    assert.ok(archHtml.includes('Arquitectura &lt;Segura&gt;'));
    assert.ok(archHtml.includes('Gentle<span>Vanguard</span>'));

    const seqSpec: GvDiagramSpec = {
      id: 'seq-demo',
      kind: 'sequence',
      title: 'Secuencia',
      subtitle: 'Flujo',
      category: 'SECUENCIA',
      version: 'v4.10.0',
      actors: [
        { id: 'a', label: 'CLI', accent: 'cyan' },
        { id: 'b', label: 'Nexus', accent: 'purple' },
      ],
      steps: [{ from: 'a', to: 'b', label: 'Inicializa', detail: 'WAL' }],
    };
    const seqHtml = buildDiagramHtml(
      seqSpec,
      'docs/assets/diagrams/seq-demo.gv-diagram.json',
      brand,
    );
    assert.ok(seqHtml.includes('<svg class="gv-seq-svg"'));
    assert.ok(seqHtml.includes('01. Inicializa'));

    const pipeSpec: GvDiagramSpec = {
      id: 'pipe-demo',
      kind: 'pipeline',
      title: 'Pipeline',
      subtitle: 'Entrega',
      category: 'PIPELINE',
      version: 'v4.10.0',
      stages: [
        {
          step: '01',
          title: 'Export',
          subtitle: 'Allowlist',
          items: ['Sin secretos'],
          accent: 'green',
        },
      ],
    };
    const pipeHtml = buildDiagramHtml(
      pipeSpec,
      'docs/assets/diagrams/pipe-demo.gv-diagram.json',
      brand,
    );
    assert.ok(pipeHtml.includes('gv-pipeline-grid'));
  });

  it('detects missing or stale compiled diagrams via visual-manifest.json', () => {
    const root = mkdtempSync(join(tmpdir(), 'gv-visual-check-'));
    const dir = join(root, 'docs', 'assets', 'diagrams');
    mkdirSync(dir, { recursive: true });
    try {
      const specRaw = JSON.stringify({
        id: 'sample',
        kind: 'pipeline',
        title: 'S',
        subtitle: 'D',
        category: 'C',
        version: 'v1',
      });
      writeFileSync(join(dir, 'sample.gv-diagram.json'), specRaw);

      // Missing manifest -> FAIL
      assert.equal(checkVisualFreshness(root).ok, false);

      // Valid manifest + PNG -> PASS
      writeFileSync(join(dir, 'sample.png'), 'PNG');
      writeFileSync(
        join(dir, 'visual-manifest.json'),
        JSON.stringify({
          canon: 'v2.0-APPLICATION-FINAL',
          tokensVersion: '2.1.0',
          entries: [
            {
              id: 'sample',
              kind: 'pipeline',
              title: 'S',
              source: 'docs/assets/diagrams/sample.gv-diagram.json',
              output: 'docs/assets/diagrams/sample.png',
              sourceSha256: sha256Text(specRaw),
              version: 'v1',
              width: 1360,
            },
          ],
        }),
      );
      assert.equal(checkVisualFreshness(root).ok, true);

      // Mutated source without re-render -> FAIL
      writeFileSync(join(dir, 'sample.gv-diagram.json'), specRaw + '\n');
      const stale = checkVisualFreshness(root);
      assert.equal(stale.ok, false);
      assert.ok(stale.findings[0]?.message.includes('cambió'));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('builds unified repo covers with transparent logo, 3-stop gradient and userSpaceOnUse SVG', () => {
    const brand = loadBrandAssets(process.cwd());
    const coverSpec: RepoCoverSpec = {
      id: 'demo-repo',
      repo: 'EmmanuelOrtiz87/Demo',
      category: 'APP DEMO',
      title: 'GV Demo',
      subtitle: 'Subtítulo <seguro> en una sola línea.',
      version: 'v1.0.0',
      chips: ['Windows x64', 'Local-first'],
      emblem: 'voice-studio',
      output: 'demo/cover.png',
    };
    const html = buildRepoCoverHtml(coverSpec, brand);
    assert.ok(html.includes('Gentle<span>Vanguard</span>'));
    assert.ok(html.includes('Subtítulo &lt;seguro&gt; en una sola línea.'));
    assert.ok(html.includes('gradientUnits="userSpaceOnUse"'));
    assert.ok(html.includes('#0B1020'));
  });

  it('ships the public cover and both diagrams as full-size PNGs', () => {
    for (const [path, width, height] of [
      ['covers/gentle-vanguard-public-cover.png', 2720, 880],
      ['diagrams/gv-public-architecture.png', 2800, 2114],
      ['diagrams/gv-publication-pipeline.png', 2800, 1228],
    ] as const) {
      const png = readFileSync(join(process.cwd(), 'docs/assets', path));
      assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', path);
      assert.equal(png.readUInt32BE(16), width, path);
      assert.equal(png.readUInt32BE(20), height, path);
    }
  });
});
