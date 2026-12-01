import { describe, it } from 'node:test';
import assert from 'node:assert';
import { mkdirSync, mkdtempSync, readFileSync, existsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  curateInbox,
  classifyNote,
  dedupDecision,
  exportDate,
  writeFolderIndex,
} from '../../src/knowledge/kb-curate.js';

function makeVault(): string {
  return mkdtempSync(join(tmpdir(), 'kb-curate-test-'));
}

function note(frontmatter: string, title: string): string {
  return `---\n${frontmatter}\n---\n\n# ${title}\n\nContenido de la nota.\n`;
}

describe('kb-curate', () => {
  it('clasifica por frontmatter: architecture → 02, sesiones → 04, research → 05, sin tipo → null', () => {
    const arch = note(
      'created: 2026-11-01\ntags: [engram, architecture]\ntype: architecture',
      'ADR interno',
    );
    const session = note(
      'created: 2026-11-01\nsession_id: session-20261128T0419\ntype: manual',
      'Session Summary',
    );
    const bugfix = note(
      'created: 2026-11-01\ntags: [engram, bugfix]\nengram_id: 9\ntype: bugfix',
      'Fix N+1',
    );
    assert.equal(classifyNote('engram-1-architecture.md', arch), 'architecture');
    assert.equal(classifyNote('session-20261128T0419-summary.md', session), 'sessions');
    assert.equal(classifyNote('engram-9-bugfix.md', bugfix), 'research');
    assert.equal(classifyNote('nota-sin-tipo.md', '# Algo\n\nsin frontmatter'), null);
  });

  it('dry-run no mueve nada', async () => {
    const root = makeVault();
    const inbox = join(root, 'knowledge-base', '00-inbox');
    mkdirSync(inbox, { recursive: true });
    writeFileSync(
      join(inbox, 'engram-1-architecture.md'),
      note('type: architecture', 'A'),
      'utf-8',
    );
    const report = await curateInbox({ root });
    assert.equal(report.dryRun, true);
    assert.equal(report.moved, 1);
    assert.equal(existsSync(join(inbox, 'engram-1-architecture.md')), true);
  });

  it('--apply mueve a la carpeta del esquema y genera index.md con wikilinks', async () => {
    const root = makeVault();
    const inbox = join(root, 'knowledge-base', '00-inbox');
    mkdirSync(inbox, { recursive: true });
    writeFileSync(
      join(inbox, 'engram-1-architecture.md'),
      note('created: 2026-11-01\ntype: architecture', 'ADR interno'),
      'utf-8',
    );
    writeFileSync(
      join(inbox, 'session-20261128T0419-summary.md'),
      note('session_id: session-20261128T0419', 'Session Summary'),
      'utf-8',
    );
    writeFileSync(join(inbox, 'engram-9-bugfix.md'), note('type: bugfix', 'Fix N+1'), 'utf-8');
    writeFileSync(join(inbox, 'sin-tipo.md'), '# Sin clasificación\n', 'utf-8');

    const report = await curateInbox({ root, apply: true });
    assert.equal(report.moved, 3);
    assert.equal(report.byKind.architecture, 1);
    assert.equal(report.byKind.sessions, 1);
    assert.equal(report.byKind.research, 1);
    assert.equal(
      existsSync(join(root, 'knowledge-base', '02-architecture', 'engram-1-architecture.md')),
      true,
    );
    assert.equal(existsSync(join(inbox, 'sin-tipo.md')), true, 'la nota sin tipo queda en inbox');
    assert.ok(report.indexesWritten.includes('02-architecture/index.md'));

    const index = readFileSync(
      join(root, 'knowledge-base', '02-architecture', 'index.md'),
      'utf-8',
    );
    assert.ok(index.includes('[[engram-1-architecture]]'), 'el index usa wikilinks Obsidian');
    assert.ok(index.includes('ADR interno'));
  });

  it('conflicto de nombre no pisa el destino y la nota queda contada', async () => {
    const root = makeVault();
    const inbox = join(root, 'knowledge-base', '00-inbox');
    const arch = join(root, 'knowledge-base', '02-architecture');
    mkdirSync(inbox, { recursive: true });
    mkdirSync(arch, { recursive: true });
    writeFileSync(
      join(inbox, 'engram-1-architecture.md'),
      note('type: architecture', 'Nueva'),
      'utf-8',
    );
    writeFileSync(
      join(arch, 'engram-1-architecture.md'),
      note('type: architecture', 'Vieja'),
      'utf-8',
    );
    const report = await curateInbox({ root, apply: true });
    assert.equal(report.moved, 0);
    assert.equal(report.conflicts, 1);
    assert.ok(readFileSync(join(arch, 'engram-1-architecture.md'), 'utf-8').includes('Vieja'));
  });

  it('dedupDecision: idéntico+tracked se remueve, untracked y divergente se conservan', () => {
    assert.equal(dedupDecision('mismo', 'mismo', true), 'remove-duplicate');
    assert.equal(dedupDecision('mismo', 'mismo', false), 'keep-untracked-duplicate');
    assert.equal(dedupDecision('nuevo', 'viejo', true), 'keep-divergent');
  });

  it('dedupDecision ignora el footer de re-export (solo cambia la fecha de import)', () => {
    const base = note('type: bugfix', 'Fix N+1');
    const reexported = `${base.replace(/\s+$/, '')}*Imported from Engram on 2026-10-27*\n`;
    assert.equal(dedupDecision(reexported, base, true), 'remove-duplicate');
  });

  it('conflicto divergente conservado en inbox aunque --dedup', async () => {
    const root = makeVault();
    const inbox = join(root, 'knowledge-base', '00-inbox');
    const arch = join(root, 'knowledge-base', '02-architecture');
    mkdirSync(inbox, { recursive: true });
    mkdirSync(arch, { recursive: true });
    writeFileSync(
      join(inbox, 'engram-2-architecture.md'),
      note('type: architecture', 'Version inbox'),
      'utf-8',
    );
    writeFileSync(
      join(arch, 'engram-2-architecture.md'),
      note('type: architecture', 'Version destino'),
      'utf-8',
    );
    const report = await curateInbox({ root, apply: true, dedup: true });
    assert.equal(report.divergent, 1);
    assert.equal(report.duplicatesRemoved, 0);
    assert.equal(existsSync(join(inbox, 'engram-2-architecture.md')), true);
  });

  it('exportDate extrae la fecha del footer de sync', () => {
    assert.equal(exportDate('x\n*Imported from Engram on 2026-10-27*\n'), '2026-10-27');
    assert.equal(exportDate('sin footer'), '');
  });

  it('--supersede: la export más fresca gana y el inbox converge', async () => {
    const root = makeVault();
    const inbox = join(root, 'knowledge-base', '00-inbox');
    const arch = join(root, 'knowledge-base', '02-architecture');
    mkdirSync(inbox, { recursive: true });
    mkdirSync(arch, { recursive: true });
    const footer = (date) => `*Imported from Engram on ${date}*`;
    // inbox más fresca: su contenido debe ganar en el destino
    writeFileSync(
      join(inbox, 'nuevo.md'),
      note('type: architecture', 'Contenido fresco') + footer('2026-11-20'),
      'utf-8',
    );
    writeFileSync(
      join(arch, 'nuevo.md'),
      note('type: architecture', 'Contenido viejo') + footer('2026-10-01'),
      'utf-8',
    );
    // inbox más vieja: el destino ya está al día, la copia de inbox se descarta
    writeFileSync(
      join(inbox, 'viejo.md'),
      note('type: architecture', 'Version vieja') + footer('2026-09-01'),
      'utf-8',
    );
    writeFileSync(
      join(arch, 'viejo.md'),
      note('type: architecture', 'Version actual') + footer('2026-11-01'),
      'utf-8',
    );
    // misma fecha y contenido distinto: queda para humano
    writeFileSync(
      join(inbox, 'empate.md'),
      note('type: architecture', 'Inbox') + footer('2026-11-15'),
      'utf-8',
    );
    writeFileSync(
      join(arch, 'empate.md'),
      note('type: architecture', 'Destino') + footer('2026-11-15'),
      'utf-8',
    );

    const report = await curateInbox({ root, apply: true, supersede: true });
    assert.equal(report.superseded, 2);
    assert.equal(report.unresolved, 1);
    assert.ok(readFileSync(join(arch, 'nuevo.md'), 'utf-8').includes('Contenido fresco'));
    assert.ok(readFileSync(join(arch, 'viejo.md'), 'utf-8').includes('Version actual'));
    assert.equal(existsSync(join(inbox, 'nuevo.md')), false);
    assert.equal(existsSync(join(inbox, 'viejo.md')), false);
    assert.equal(existsSync(join(inbox, 'empate.md')), true);
  });

  it('writeFolderIndex ordena por fecha descendente', () => {
    const root = makeVault();
    const dir = join(root, '02-architecture');
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, 'b-nuevo.md'),
      note('created: 2026-11-20\ntype: architecture', 'Nuevo'),
      'utf-8',
    );
    writeFileSync(
      join(dir, 'a-viejo.md'),
      note('created: 2026-10-01\ntype: architecture', 'Viejo'),
      'utf-8',
    );
    writeFolderIndex(root, '02-architecture');
    const index = readFileSync(join(dir, 'index.md'), 'utf-8');
    assert.ok(index.indexOf('[[b-nuevo]]') < index.indexOf('[[a-viejo]]'));
  });
});
