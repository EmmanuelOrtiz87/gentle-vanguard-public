import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import {
  formatReadback,
  parseLsTree,
  readbackPublishedTree,
  treeFingerprint,
  type GitResult,
  type GitRunner,
} from '../../src/infrastructure/public-readback.js';

const HEAD = '1'.repeat(40);
const REMOTE = '2'.repeat(40);
const OTHER = '3'.repeat(40);

function ok(stdout = ''): GitResult {
  return { status: 0, stdout, stderr: '' };
}

function fail(stderr = 'boom'): GitResult {
  return { status: 1, stdout: '', stderr };
}

function lsTree(entries: Array<[string, string]>): string {
  return entries.map(([path, blob]) => `100644 blob ${blob}\t${path}\0`).join('');
}

/**
 * Runner falso: responde por comando completo. Cada test declara SOLO lo que
 * el flujo debe pedir; un comando inesperado hace fallar el test (contrato de
 * la secuencia).
 */
function runner(handlers: Record<string, GitResult>): GitRunner {
  return (args) => {
    const key = args.join(' ');
    const handler = handlers[key];
    if (!handler) throw new Error(`git inesperado: ${key}`);
    return handler;
  };
}

describe('parseLsTree', () => {
  it('mapea path -> blob y ignora submodules', () => {
    const stdout =
      lsTree([
        ['README.md', 'aaa'],
        ['docs/guia.md', 'bbb'],
      ]) + `160000 commit ${'c'.repeat(40)}\tsub/mod\0`;
    const files = parseLsTree(stdout);
    assert.equal(files.get('README.md'), 'aaa');
    assert.equal(files.get('docs/guia.md'), 'bbb');
    assert.equal(files.has('sub/mod'), false);
  });
});

describe('treeFingerprint', () => {
  it('es estable ante distinto orden de inserción', () => {
    const a = new Map([
      ['b.md', '222'],
      ['a.md', '111'],
    ]);
    const b = new Map([
      ['a.md', '111'],
      ['b.md', '222'],
    ]);
    assert.equal(treeFingerprint(a), treeFingerprint(b));
    assert.match(treeFingerprint(a), /^[0-9a-f]{64}$/);
  });

  it('cambia si cambia un blob o un path', () => {
    const base = new Map([['a.md', '111']]);
    assert.notEqual(treeFingerprint(new Map([['a.md', '999']])), treeFingerprint(base));
    assert.notEqual(treeFingerprint(new Map([['b.md', '111']])), treeFingerprint(base));
  });
});

describe('readbackPublishedTree', () => {
  it('certifica cuando el remoto sirve exactamente el commit publicado', () => {
    const result = readbackPublishedTree({
      repoDir: '.',
      remoteUrl: 'https://example/repo.git',
      branch: 'main',
      run: runner({
        'rev-parse --verify HEAD': ok(`${HEAD}\n`),
        'ls-tree -r -z --full-tree HEAD': ok(lsTree([['a.md', 'aaa']])),
        'ls-remote https://example/repo.git refs/heads/main': ok(`${HEAD}\trefs/heads/main\n`),
      }),
    });
    assert.equal(result.ok, true);
    assert.equal(result.files, 1);
    assert.equal(result.mismatched.length, 0);
    assert.ok(formatReadback(result).includes("rama 'main': OK"));
  });

  it('certifica commits distintos con árbol idéntico', () => {
    const result = readbackPublishedTree({
      repoDir: '.',
      remoteUrl: 'origin',
      branch: 'develop',
      run: runner({
        'rev-parse --verify HEAD': ok(`${HEAD}\n`),
        'ls-tree -r -z --full-tree HEAD': ok(lsTree([['a.md', 'aaa']])),
        'ls-remote origin refs/heads/develop': ok(`${REMOTE}\trefs/heads/develop\n`),
        'fetch --no-tags origin develop': ok(''),
        'rev-parse FETCH_HEAD': ok(`${REMOTE}\n`),
        'ls-tree -r -z --full-tree FETCH_HEAD': ok(lsTree([['a.md', 'aaa']])),
      }),
    });
    assert.equal(result.ok, true);
    assert.ok(result.reason.includes('contenido idéntico'));
    assert.equal(result.fingerprint.length, 64);
  });

  it('detecta archivo distinto en el remoto y describe el drift', () => {
    const result = readbackPublishedTree({
      repoDir: '.',
      remoteUrl: 'origin',
      branch: 'main',
      run: runner({
        'rev-parse --verify HEAD': ok(`${HEAD}\n`),
        'ls-tree -r -z --full-tree HEAD': ok(lsTree([['a.md', 'aaa']])),
        'ls-remote origin refs/heads/main': ok(`${REMOTE}\trefs/heads/main\n`),
        'fetch --no-tags origin main': ok(''),
        'rev-parse FETCH_HEAD': ok(`${REMOTE}\n`),
        'ls-tree -r -z --full-tree FETCH_HEAD': ok(lsTree([['a.md', OTHER]])),
      }),
    });
    assert.equal(result.ok, false);
    assert.deepEqual(result.mismatched, [{ path: 'a.md', local: 'aaa', remote: OTHER }]);
    const line = formatReadback(result);
    assert.ok(line.includes('DRIFT'));
    assert.ok(line.includes('a.md'));
  });

  it('detecta faltantes y extras entre local y remoto', () => {
    const result = readbackPublishedTree({
      repoDir: '.',
      remoteUrl: 'origin',
      branch: 'main',
      run: runner({
        'rev-parse --verify HEAD': ok(`${HEAD}\n`),
        'ls-tree -r -z --full-tree HEAD': ok(lsTree([['solo-local.md', 'aaa']])),
        'ls-remote origin refs/heads/main': ok(`${REMOTE}\trefs/heads/main\n`),
        'fetch --no-tags origin main': ok(''),
        'rev-parse FETCH_HEAD': ok(`${REMOTE}\n`),
        'ls-tree -r -z --full-tree FETCH_HEAD': ok(lsTree([['solo-remoto.md', 'bbb']])),
      }),
    });
    assert.equal(result.ok, false);
    assert.deepEqual(result.missing, ['solo-local.md']);
    assert.deepEqual(result.extra, ['solo-remoto.md']);
    assert.ok(formatReadback(result).includes('faltan en remoto'));
  });

  it('falla explícito cuando la rama no existe en el remoto', () => {
    const result = readbackPublishedTree({
      repoDir: '.',
      remoteUrl: 'origin',
      branch: 'main',
      run: runner({
        'rev-parse --verify HEAD': ok(`${HEAD}\n`),
        'ls-tree -r -z --full-tree HEAD': ok(lsTree([])),
        'ls-remote origin refs/heads/main': ok(''),
      }),
    });
    assert.equal(result.ok, false);
    assert.ok(result.reason.includes('no existe en el remoto'));
  });

  it('falla explícito cuando el remoto no responde', () => {
    const result = readbackPublishedTree({
      repoDir: '.',
      remoteUrl: 'origin',
      branch: 'main',
      run: runner({
        'rev-parse --verify HEAD': ok(`${HEAD}\n`),
        'ls-tree -r -z --full-tree HEAD': ok(lsTree([])),
        'ls-remote origin refs/heads/main': fail('could not resolve host'),
      }),
    });
    assert.equal(result.ok, false);
    assert.ok(result.reason.includes('no respondió'));
  });
});

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });
}

describe('readbackPublishedTree (git real)', () => {
  it('certifica un push real y detecta drift posterior', () => {
    const root = mkdtempSync(join(tmpdir(), 'gv-readback-'));
    try {
      const remoteDir = join(root, 'remote.git');
      const work = join(root, 'work');
      mkdirSync(remoteDir);
      git(root, 'init', '--bare', 'remote.git');
      mkdirSync(work);
      git(work, 'init');
      git(work, 'checkout', '-b', 'main');
      git(work, 'config', 'user.email', 'test@example.com');
      git(work, 'config', 'user.name', 'Test');
      writeFileSync(join(work, 'a.md'), 'hola\n');
      writeFileSync(join(work, 'b.md'), 'mundo\n');
      git(work, 'add', '.');
      git(work, 'commit', '-m', 'init');
      git(work, 'push', remoteDir, 'main');

      const certified = readbackPublishedTree({
        repoDir: work,
        remoteUrl: remoteDir,
        branch: 'main',
        timeoutMs: 30_000,
      });
      assert.equal(certified.ok, true);
      assert.equal(certified.files, 2);
      assert.equal(certified.fingerprint.length, 64);

      // Segundo clon: cambia un archivo y empuja — el remoto deja de servir
      // el commit que 'work' publicó.
      const other = join(root, 'other');
      git(root, 'clone', '-b', 'main', remoteDir, other);
      git(other, 'config', 'user.email', 'test@example.com');
      git(other, 'config', 'user.name', 'Test');
      writeFileSync(join(other, 'a.md'), 'cambiado\n');
      git(other, 'add', '.');
      git(other, 'commit', '-m', 'drift');
      git(other, 'push', 'origin', 'main');

      const drifted = readbackPublishedTree({
        repoDir: work,
        remoteUrl: remoteDir,
        branch: 'main',
        timeoutMs: 30_000,
      });
      assert.equal(drifted.ok, false);
      assert.deepEqual(
        drifted.mismatched.map((m) => m.path),
        ['a.md'],
      );
      assert.equal(drifted.extra.length, 0);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
