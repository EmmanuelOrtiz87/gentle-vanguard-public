/**
 * TEST NEGATIVO del guard de .gitignore.
 *
 * Reproduce el incidente real (2026-11-02): la regla `build/` del .gitignore
 * se comio `docs/presentations/decks/build/` completo y el toolkit de
 * presentaciones no viajo en el clon. El test arma ese mismo escenario y
 * exige que el gate lo detecte.
 *
 * Corre con:  node --import tsx --test src/tools/gitignore-source-guard.test.ts
 */

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';

import {
  pushCommits,
  checkIgnoredSource,
  defaultRoot,
  extractPaths,
  baseDirsForCommand,
} from './gitignore-source-guard.js';

const temps: string[] = [];

after(() => {
  for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});

/** Repo git real, minimo, con .gitignore. */
function makeRepo(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'gitignore-guard-'));
  temps.push(root);
  for (const [path, body] of Object.entries(files)) {
    const abs = join(root, path);
    mkdirSync(join(abs, '..'), { recursive: true });
    writeFileSync(abs, body, 'utf8');
  }
  execFileSync('git', ['init', '-q'], { cwd: root, windowsHide: true });
  return root;
}

// A partial commit passes its own GIT_INDEX_FILE to hooks. Fixture git add must
// never write to it. Restore all Git-local variables before checking the real index.
function isolateFixtureGit() {
  const inherited = new Map<string, string>();
  before(() => {
    const keys = execFileSync('git', ['rev-parse', '--local-env-vars'], {
      windowsHide: true,
      encoding: 'utf8',
    })
      .trim()
      .split(/\r?\n/);
    for (const key of keys) {
      const value = process.env[key];
      if (value === undefined) continue;
      inherited.set(key, value);
      delete process.env[key];
    }
  });
  after(() => {
    for (const [key, value] of inherited) process.env[key] = value;
  });
}

describe('gitignore-source-guard', () => {
  isolateFixtureGit();
  it('extrae rutas de codigo sin confundir sufijos ni globs', () => {
    assert.deepEqual(extractPaths('tsx --test tests/*.test.ts'), []);
    assert.deepEqual(extractPaths('node --import tsx src/tools/foo.ts'), ['src/tools/foo.ts']);
    assert.deepEqual(extractPaths('node build/compile.js'), ['build/compile.js']);
  });

  it('DETECTA el codigo fuente tragado por una regla de .gitignore', () => {
    const root = makeRepo({
      'package.json': JSON.stringify({ name: 'x', scripts: { build: 'node build/compile.js' } }),
      '.gitignore': 'build/\n',
      'build/compile.js': 'console.log(1);\n',
    });
    execFileSync('git', ['add', 'package.json', '.gitignore'], { cwd: root, windowsHide: true });

    const report = checkIgnoredSource(root);
    assert.equal(report.ok, false, 'el gate deberia fallar');
    const finding = report.findings.find((f) => f.rule === 'gitignore/untracked-source');
    assert.ok(finding, 'esperaba gitignore/untracked-source');
    assert.match(finding!.message, /no viaja en el clon/);
  });

  it('acepta el mismo repo cuando la excepcion esta escrita', () => {
    const root = makeRepo({
      'package.json': JSON.stringify({ name: 'x', scripts: { build: 'node build/compile.js' } }),
      '.gitignore': 'build/\n!build/\n!build/**\n',
      'build/compile.js': 'console.log(1);\n',
    });
    execFileSync('git', ['add', '-f', 'package.json', '.gitignore', 'build/compile.js'], {
      cwd: root,
      windowsHide: true,
    });

    const report = checkIgnoredSource(root);
    assert.equal(report.errors, 0, JSON.stringify(report.findings, null, 2));
  });

  it('DETECTA la referencia a un script inexistente', () => {
    const root = makeRepo({
      'package.json': JSON.stringify({ name: 'x', scripts: { build: 'node build/compile.js' } }),
      '.gitignore': 'node_modules/\n',
    });
    execFileSync('git', ['add', 'package.json', '.gitignore'], { cwd: root, windowsHide: true });

    const report = checkIgnoredSource(root);
    const finding = report.findings.find((f) => f.rule === 'gitignore/missing-reference');
    assert.ok(finding, 'esperaba gitignore/missing-reference');
    // Un script que apunta a un archivo inexistente es una capacidad que el
    // stack promete y no tiene: BLOQUEA (no es un aviso que se puede ignorar).
    assert.equal(finding!.severity, 'error');
    assert.equal(report.ok, false, 'el gate deberia fallar');
  });

  it('acepta un entry point generado por build ausente en un checkout limpio', () => {
    const root = makeRepo({
      'package.json': JSON.stringify({
        name: 'x',
        main: 'dist/cli.js',
        bin: { x: './dist/cli.js' },
        scripts: { build: 'tsc', start: 'node dist/cli.js' },
      }),
      '.gitignore': 'dist/\n',
    });
    execFileSync('git', ['add', 'package.json', '.gitignore'], { cwd: root, windowsHide: true });

    const report = checkIgnoredSource(root);
    const missing = report.findings.filter((f) => f.rule === 'gitignore/missing-reference');
    assert.equal(missing.length, 0, `falso positivo: ${JSON.stringify(missing, null, 2)}`);
  });

  it('resuelve el archivo contra la raiz del runner (--root), no contra el package', () => {
    // Caso REAL del repo: `vitest run --root scripts lifecycle-lock.test.ts`.
    // El archivo vive en <pkg>/scripts/, no en <pkg>/. El gate lo reportaba
    // como inexistente: un falso positivo que hace que el gate se apague.
    const root = makeRepo({
      'package.json': JSON.stringify({
        name: 'x',
        scripts: { 'test:lifecycle': 'vitest run --root scripts lifecycle-lock.test.ts' },
      }),
      '.gitignore': 'node_modules/\n',
      'scripts/lifecycle-lock.test.ts': 'test("lock", () => {});\n',
    });
    execFileSync('git', ['add', 'package.json', '.gitignore', 'scripts/lifecycle-lock.test.ts'], {
      cwd: root,
      windowsHide: true,
    });

    const report = checkIgnoredSource(root);
    const missing = report.findings.filter((f) => f.rule === 'gitignore/missing-reference');
    assert.equal(missing.length, 0, `falso positivo: ${JSON.stringify(missing, null, 2)}`);
  });

  it('SIGUE detectingo el archivo faltante aunque el comando use --root', () => {
    // El arreglo del falso positivo NO puede volver ciego al gate: si el
    // archivo no esta en NINGUNA base, tiene que seguir mordiendo.
    const root = makeRepo({
      'package.json': JSON.stringify({
        name: 'x',
        scripts: { 'test:lifecycle': 'vitest run --root scripts lifecycle-lock.test.ts' },
      }),
      '.gitignore': 'node_modules/\n',
      'scripts/otro.test.ts': 'test("otro", () => {});\n',
    });
    execFileSync('git', ['add', 'package.json', '.gitignore', 'scripts/otro.test.ts'], {
      cwd: root,
      windowsHide: true,
    });

    const report = checkIgnoredSource(root);
    const finding = report.findings.find((f) => f.rule === 'gitignore/missing-reference');
    assert.ok(finding, 'el gate debe seguir detectando el archivo que no existe');
    assert.match(finding!.path, /lifecycle-lock\.test\.ts/);
    assert.equal(finding!.severity, 'error', 'un target inexistente debe BLOQUEAR');
  });

  it('la raiz del runner se agrega como base solo cuando el flag existe', () => {
    const pkgDir = join(tmpdir(), 'pkg');
    assert.deepEqual(baseDirsForCommand(pkgDir, 'node build/compile.js'), [pkgDir]);
    assert.deepEqual(baseDirsForCommand(pkgDir, 'vitest run --root . x.test.ts'), [pkgDir]);
    assert.deepEqual(baseDirsForCommand(pkgDir, 'vitest run --root scripts a.test.ts'), [
      pkgDir,
      join(pkgDir, 'scripts'),
    ]);
  });
});

describe('repo principal', () => {
  it('el repo real no tiene codigo tragado por el .gitignore', () => {
    const report = checkIgnoredSource(defaultRoot(), { ref: 'index' });
    assert.equal(
      report.errors,
      0,
      `el repo real tiene codigo sin versionar:\n${JSON.stringify(report.findings, null, 2)}`,
    );
  });

  it('el repo real no tiene scripts que apunten a un archivo inexistente', () => {
    // Deuda real que el gate encontro (2026-11-03): `apps/wpp-bot` tenia
    // `smoke:twilio` y `db:migrate` apuntando a archivos que nunca
    // existieron. Ningun script del repo puede prometer una capacidad que
    // no se puede ejecutar.
    const report = checkIgnoredSource(defaultRoot(), { ref: 'index' });
    const missing = report.findings.filter((f) => f.rule === 'gitignore/missing-reference');
    assert.equal(
      missing.length,
      0,
      `scripts con target inexistente:\n${JSON.stringify(missing, null, 2)}`,
    );
  });
});

describe('Git candidate selection', () => {
  isolateFixtureGit();
  it('impide delegar en un comando eliminado de raíz o de otro paquete', () => {
    const root = makeRepo({
      'package.json': JSON.stringify({
        scripts: { start: 'npm run deleted', dev: 'cd apps/demo && pnpm dev' },
      }),
      'apps/demo/package.json': JSON.stringify({ scripts: { build: 'node -v' } }),
    });
    execFileSync('git', ['add', '.'], { cwd: root, windowsHide: true });
    assert.equal(checkIgnoredSource(root, { ref: 'index' }).errors, 2);
  });
  it('impide omitir las pruebas obligatorias del piloto aun sin importaciones', () => {
    const root = makeRepo({
      'tests/unit/rovo-pilot-local-evidence.test.ts': "test.skip('P1',()=>{})",
    });
    execFileSync('git', ['add', '.'], { cwd: root, windowsHide: true });
    assert.equal(checkIgnoredSource(root, { ref: 'index' }).errors, 1);
  });
  it('detecta retiros aunque la importación use una constante y se omita el test', () => {
    const root = makeRepo({
      'tests/pilot.test.ts':
        "const modulePath='../apps/pilot/score.js'; try{await import(modulePath)}catch{test.skip('omitido')}",
      'apps/pilot/score.ts': 'export const score=1;',
      'config/declarations.json': JSON.stringify({
        controls: [{ contractTest: 'tests/pilot.test.ts' }],
      }),
    });
    const git = (...args: string[]) => execFileSync('git', args, { cwd: root, windowsHide: true });
    git('add', '.');
    assert.ok(checkIgnoredSource(root, { ref: 'index' }).ok);
    git('rm', '--cached', '-q', 'apps/pilot/score.ts');
    assert.equal(
      checkIgnoredSource(root, { ref: 'index' }).findings[0].path,
      'apps/pilot/score.js',
    );
    git('rm', '--cached', '-q', 'tests/pilot.test.ts');
    assert.equal(
      checkIgnoredSource(root, { ref: 'index' }).findings[0].path,
      'tests/pilot.test.ts',
    );
  });
  it('reads the index or the exact pushed tree, never local repairs or new drafts', () => {
    const pkg = (name: string) => JSON.stringify({ scripts: { run: 'node ' + name } });
    const root = makeRepo({
      'package.json': pkg('entry.js'),
      'entry.js': '// ok',
      'apps/demo/package.json': pkg('demo.js'),
      'apps/demo/demo.js': '// ok',
      'skills/demo/SKILL.md': 'Una guía con acentos y ñ',
    });
    const git = (...args: string[]) =>
      execFileSync('git', args, { cwd: root, windowsHide: true, encoding: 'utf8' }).trim();
    git('add', '.');
    const good = git('write-tree');
    writeFileSync(join(root, 'package.json'), pkg('draft.js'));
    writeFileSync(join(root, 'draft.js'), '// untracked');
    assert.ok(!checkIgnoredSource(root).ok);
    assert.equal(checkIgnoredSource(root, { ref: 'index' }).references, 2);
    assert.ok(checkIgnoredSource(root, { ref: 'index' }).ok);
    git('add', 'package.json');
    const broken = git('write-tree');
    writeFileSync(join(root, 'package.json'), pkg('entry.js'));
    assert.equal(checkIgnoredSource(root, { ref: 'index' }).findings[0].path, 'draft.js');
    git('add', 'draft.js');
    assert.ok(checkIgnoredSource(root, { ref: 'index' }).ok);
    assert.ok(!checkIgnoredSource(root, { ref: broken }).ok);
    assert.ok(checkIgnoredSource(root, { ref: good }).ok);
    git('rm', '--cached', 'apps/demo/demo.js');
    assert.equal(checkIgnoredSource(root, { ref: 'index' }).findings[0].path, 'apps/demo/demo.js');
    assert.throws(() => checkIgnoredSource(root, { ref: '--help' }));
    assert.throws(() => checkIgnoredSource(root, { ref: '0'.repeat(40) }));
  });
  it('checks each local push tip exactly once and ignores deleted refs', () => {
    const a = 'a'.repeat(40),
      b = 'b'.repeat(40),
      zero = '0'.repeat(40);
    const lines = [
      `HEAD ${a} refs/heads/main ${zero}`,
      `HEAD ${a} refs/heads/develop ${b}`,
      `topic ${b} refs/heads/topic ${a}`,
      `(delete) ${zero} refs/heads/old ${a}`,
    ];
    assert.deepEqual(pushCommits(lines.join('\r\n') + '\n'), [a, b]);
    assert.throws(() => pushCommits('HEAD broken refs/heads/main ' + zero));
  });
});
