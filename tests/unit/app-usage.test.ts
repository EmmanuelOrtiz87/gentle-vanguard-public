import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { updateDocs } from '../../src/ops/app-reference.mts';
import { validate } from '../../src/ops/app-usage.mts';

function repo(t: TestContext) {
  const cwd = mkdtempSync(join(tmpdir(), 'gv-usage-test-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd, windowsHide: true, encoding: 'utf8' });
  git('init', '-q');
  git('config', 'core.hooksPath', join(cwd, 'disabled'));
  git('config', 'user.name', 'test');
  git('config', 'user.email', 'test@example.invalid');
  function write(p: string, content: string, stage = true) {
    mkdirSync(dirname(join(cwd, p)), { recursive: true });
    writeFileSync(join(cwd, p), content);
    if (stage) git('add', '--', p);
  }
  const staged = (p: string) => git('show', ':' + p);
  const commit = () => git('commit', '-qm', 'test');
  return { cwd, git, write, staged, commit };
}
const button = '<button>Exportar CSV</button>\n';
const advice = {
  cita: 'Exportar CSV',
  resumen: 'Se agregó Exportar CSV.',
  uso: 'Elegí "Exportar CSV" para descargar los datos.',
};
const result = { cambios: [advice] };
test('native and standalone manuals use staged files of their own edition only', async (t) => {
  const { cwd, write, commit, staged, git } = repo(t);
  const dir = 'apps/gv-music/';
  for (const p of ['', 'standalone/']) write(dir + p + 'README.md', '# Manual ' + p + '\n');
  commit();
  write(dir + 'src/main.ts', button + "const token = 'sensitive';\n");
  write(dir + 'src/main.ts', 'unstaged', false);
  write(dir + 'internal.ts', 'controlInterno();');
  write(dir + 'src/view.test.ts', 'testOnly()');
  const seen: string[] = [];
  const run = () =>
    updateDocs(cwd, '--staged', '', async (d) => {
      seen.push(d);
      return result;
    });
  await run();
  assert.equal(seen.length, 2);
  assert.match(seen[0], /controlInterno/);
  assert.doesNotMatch(seen[1], /controlInterno/);
  assert.doesNotMatch(seen.join(''), /sensitive|unstaged|testOnly/);
  for (const p of ['', 'standalone/']) {
    assert.ok(staged(dir + p + 'README.md').startsWith('# Manual ' + p));
    assert.ok(staged(dir + p + 'README.md').includes('](docs/uso.md)'));
    assert.ok(staged(dir + p + 'docs/uso.md').includes(advice.uso));
  }
  const tree = git('write-tree');
  await run();
  assert.equal(seen.length, 2);
  assert.equal(git('write-tree'), tree);
  await updateDocs(cwd, '--check');
  git('restore', '--staged', '--', dir + 'src/main.ts', dir + 'internal.ts');
  await assert.rejects(run(), /Borrador sin cambios/);
});

test('sandbox updates the printable guide, avoids duplicates and filters internal changes', async (t) => {
  const { cwd, write, commit, staged } = repo(t);
  const dir = 'apps/kairos-agenda/';
  write(dir + 'public/manual.html', '<main>Manual</main>\n<footer>Fin</footer>');
  write(dir + 'README.md', '# Kairós');
  commit();
  write(dir + 'public/index.html', button);
  await updateDocs(cwd, '--staged', '', async () => result);
  assert.match(staged(dir + 'public/manual.html'), /<li>Elegí[^]*<\/main>\n<footer>Fin/);
  const prev = staged(dir + 'README.md');
  commit();
  write(dir + 'public/index.html', button + '<!-- estructura -->\n');
  await updateDocs(cwd, '--staged', '', async () => ({ cambios: [] }));
  assert.equal(staged(dir + 'README.md'), prev);
  commit();
  write(dir + 'tests/unit.ts', button);
  await updateDocs(cwd, '--staged', '', async () => assert.fail());
});

test('independent Deck writes distribution, HTML and Markdown without the stack', async (t) => {
  const { cwd, write, commit, staged } = repo(t);
  write('README.md', '# GV Deck');
  write('personal/docs/guia.html', '<html>Guía</html>');
  write('personal/distribution/uso.md', '# Distribución');
  commit();
  write('personal/android/Main.kt', button);
  await updateDocs(cwd, '--staged', 'GV Deck', async () => result);
  assert.ok(staged('README.md').includes('](personal/docs/uso.md)'));
  for (const p of ['docs/uso.md', 'distribution/uso.md', 'docs/guia.html'])
    assert.ok(staged('personal/' + p).includes(advice.uso));
});

test('network failure, dirty README and concurrent staging leave no partial guides', async (t) => {
  const { cwd, git, write, commit, staged } = repo(t);
  write('README.md', '# Texto');
  commit();
  write('server.ts', button);
  const tree = git('write-tree');
  await assert.rejects(
    updateDocs(cwd, '--staged', 'Local', async () => {
      throw Error('offline');
    }),
    /offline/,
  );
  assert.equal(git('write-tree'), tree);
  write('README.md', 'personal', false);
  await assert.rejects(
    updateDocs(cwd, '--staged', 'Local', async () => result),
    /protegidos/,
  );
  assert.equal(readFileSync(join(cwd, 'README.md'), 'utf8'), 'personal');
  assert.equal(staged('README.md'), '# Texto');
  assert.equal(git('ls-files', 'docs'), '');
  await assert.rejects(
    updateDocs(cwd, '--staged', 'Local', async () => {
      write('another.ts', 'x');
      return result;
    }),
    /índice/,
  );
  write('README.md', '# Uso manual');
  write('docs/uso.md', 'Guía revisada');
  await updateDocs(cwd, '--staged', 'Local', async () => assert.fail());
});

test('requires evidence, preserves verified instructions and rejects unsafe prose', () => {
  for (const uso of [
    'Usá "Exportar PDF" ahora',
    'Abrí Exportar CSV <script>',
    'Exportar CSV en https://example.invalid',
    'Pregunté por Exportar CSV.',
    'Exportar CSV con 14 campos',
  ]) {
    assert.throws(() => validate('+' + button, { cambios: [{ ...advice, uso }] }));
  }
  assert.throws(() => validate('+' + button, { cambios: [{ ...advice, cita: 'No existe' }] }));
  const note = '+// @gv-doc Elegí Exportar CSV.';
  assert.throws(() => validate(note, { cambios: [] }));
  assert.equal(validate(note, { cambios: [{ ...advice }] })[0].uso, 'Elegí Exportar CSV.');
});
