import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  extractLocalMarkdownImages,
  findUnclosedFenceLine,
  runDocsQualityGate,
} from './docs-quality-gate.js';

function writeFixtureFile(root: string, rel: string, content: string): void {
  const abs = join(root, rel);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, content, 'utf-8');
}

function createCleanFixture(): string {
  const root = mkdtempSync(join(tmpdir(), 'gv-docs-quality-'));
  writeFixtureFile(
    root,
    'config/apps.registry.json',
    JSON.stringify({ apps: [{ id: 'demo-app', dir: 'apps/demo-app' }] }, null, 2),
  );
  writeFixtureFile(
    root,
    'config/apps.registry-exclusions.json',
    JSON.stringify({ excluded: [] }, null, 2),
  );
  writeFixtureFile(root, 'packages/core/README.md', '# Core\n\nPaquete base.\n');
  writeFixtureFile(root, 'apps/demo-app/README.md', '# Demo\n\n![Vista](shot.png)\n');
  writeFixtureFile(root, 'apps/demo-app/shot.png', 'PNG');
  writeFixtureFile(root, 'apps/demo-app/docs/uso.md', '# Demo · Guía de uso\n\nPasos reales.\n');
  writeFixtureFile(root, 'README.md', '# Root\n\n```bash\necho ok\n```\n');
  writeFixtureFile(root, 'README-PUBLIC.md', '# Public\n\nInstalación directa.\n');
  return root;
}

describe('docs-quality-gate', () => {
  it('passes on a clean fixture', () => {
    const root = createCleanFixture();
    try {
      const report = runDocsQualityGate(root);
      assert.equal(report.ok, true, JSON.stringify(report.findings));
      assert.equal(report.findings.length, 0);
      assert.ok(report.checkedFiles >= 5);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('detects missing package README, app README, and app usage guide', () => {
    const root = createCleanFixture();
    try {
      mkdirSync(join(root, 'packages', 'empty-pkg'), { recursive: true });
      writeFixtureFile(
        root,
        'config/apps.registry.json',
        JSON.stringify(
          {
            apps: [
              { id: 'demo-app', dir: 'apps/demo-app' },
              { id: 'broken-app', dir: 'apps/broken-app' },
            ],
          },
          null,
          2,
        ),
      );
      mkdirSync(join(root, 'apps', 'broken-app'), { recursive: true });

      const report = runDocsQualityGate(root);
      assert.equal(report.ok, false);
      const checks = new Set(report.findings.map((f) => f.check));
      assert.ok(checks.has('package-readme'));
      assert.ok(checks.has('app-readme'));
      assert.ok(checks.has('app-usage-guide'));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('detects unclosed code fences while allowing nested fences', () => {
    assert.equal(findUnclosedFenceLine('````md\n```bash\necho hi\n```\n````\n'), null);
    assert.equal(findUnclosedFenceLine('Intro\n```bash\necho hi\n'), 2);
  });

  it('detects broken relative images and ignores URLs and inline code examples', () => {
    const md = [
      '![ok](local.png)',
      '![remote](https://example.com/a.png)',
      '`![inline](missing-inline.png)`',
      '```md',
      '![fenced](missing-fenced.png)',
      '```',
      '![missing](does-not-exist.png "title")',
    ].join('\n');

    const imgs = extractLocalMarkdownImages(md);
    assert.deepEqual(
      imgs.map((i) => i.target),
      ['local.png', 'does-not-exist.png'],
    );

    const root = createCleanFixture();
    try {
      writeFixtureFile(root, 'apps/demo-app/README.md', '# Demo\n\n![Rota](missing.png)\n');
      const report = runDocsQualityGate(root);
      assert.equal(report.ok, false);
      assert.ok(report.findings.some((f) => f.check === 'broken-image'));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('detects stack leaks in public and standalone READMEs', () => {
    const root = createCleanFixture();
    try {
      writeFixtureFile(root, 'README-PUBLIC.md', 'Ver ../../rules/foo.md\n');
      writeFixtureFile(
        root,
        'apps/demo-app/standalone/README.md',
        '# Demo\n\nEjecutá desde Command Center o `cd apps/demo-app`.\n',
      );

      const report = runDocsQualityGate(root);
      assert.equal(report.ok, false);
      const leaks = report.findings.filter((f) => f.check === 'standalone-leak');
      assert.ok(leaks.length >= 3);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('detects standalone installer SHA-256 version drift', () => {
    const root = createCleanFixture();
    try {
      writeFixtureFile(root, 'apps/gv-music/package.json', JSON.stringify({ version: '0.2.4' }));
      writeFixtureFile(
        root,
        'apps/gv-music/standalone/README.md',
        '# GV Music\n\n```powershell\nGet-FileHash .\\GV-Music-0.2.3-Windows-x64.exe -Algorithm SHA256\n```\n',
      );

      const report = runDocsQualityGate(root);
      assert.equal(report.ok, false);
      assert.ok(
        report.findings.some(
          (f) =>
            f.check === 'standalone-version' && f.file === 'apps/gv-music/standalone/README.md',
        ),
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('passes on the live GentleVanguard repository', () => {
    const report = runDocsQualityGate(process.cwd());
    assert.equal(report.ok, true, JSON.stringify(report.findings, null, 2));
  });
});
