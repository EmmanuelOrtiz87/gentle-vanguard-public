import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { acquirePrepushLock } from './prepush-gate.js';
import {
  firstPushBase,
  assertKnownAppScope,
  classifyAppScope,
  inspectAppScope,
} from './prepush-app-scope.js';

test('solo comandos MCP de OpenCode conocidos no afectan consumidores de modelos de apps', () => {
  const before = {
    model: 'provider/model',
    mcp: { servers: { memory: { command: ['npx', 'memory'], enabled: true } } },
  };
  const after = structuredClone(before);
  after.mcp.servers.memory.command = ['node', 'native-launch'];
  const pair = () => [JSON.stringify(before), JSON.stringify(after)] as [string, string];
  assert.equal(classifyAppScope(['opencode.json'], pair).mode, 'none');
  // Un cambio de modelo/proveedor/MCP afecta a todas las apps que consumen
  // agentes: el impacto es global (barrido completo), no "desconocido".
  after.model = 'different/model';
  assert.equal(classifyAppScope(['opencode.json'], pair).mode, 'full');
  after.model = before.model;
  after.mcp.servers.memory.enabled = false;
  assert.equal(classifyAppScope(['opencode.json'], pair).mode, 'full');
});

test('documentación editorial no propone una auditoría de apps', () => {
  assert.equal(
    classifyAppScope([
      'docs/alexandria/README.md',
      'docs/alexandria/propuesta.pdf',
      'scripts/alexandria/build-doc-guia.ts',
    ]).mode,
    'none',
  );
});

test('selecciona las apps directas una vez, en orden estable', () => {
  const scope = classifyAppScope([
    'apps/b/tests/a.ts',
    'apps/a/public/main.js',
    'apps/b/README.md',
  ]);
  assert.equal(scope.mode, 'apps');
  assert.deepEqual(scope.apps, ['a', 'b']);
});

test('solo los insumos compartidos conocidos amplían el alcance', () => {
  for (const path of ['packages/shared/x.ts', 'pnpm-lock.yaml']) {
    assert.equal(classifyAppScope(['apps/a/test.mjs', path]).mode, 'full', path);
  }
  // Superficie del stack: impacto global (barrido completo), no desconocido.
  for (const path of ['src/x.ts', 'scripts/alexandria/sync-core-contract.ts', 'config/otro.json']) {
    assert.equal(classifyAppScope(['apps/a/test.mjs', path]).mode, 'full', path);
    assert.equal(classifyAppScope([path]).mode, 'full', path);
  }
  // Superficie sin runtime de apps: docs, skills, reportes y tests del stack.
  for (const path of [
    'docs/build.ts',
    'skills/impeccable/SKILL.md',
    'reports/audits/x.json',
    'tests/unit/x.test.ts',
  ]) {
    assert.equal(classifyAppScope([path]).mode, 'none', path);
  }
  assert.equal(classifyAppScope(null).mode, 'unknown');
  assert.equal(classifyAppScope(['pnpm-lock.yaml', 'src/unknown.ts']).mode, 'full');
});

test('los reportes pasivos del incidente no seleccionan apps', () => {
  assert.equal(
    classifyAppScope([
      'reports/audits/model-catalog-latest.json',
      'reports/audits/workspace-reconciliation-2026-11-17.json',
    ]).mode,
    'none',
  );
});

test('un alcance desconocido no llega al ejecutor, aunque exista una dependencia compartida', () => {
  let executions = 0;
  // Una ruta sin clasificacion (no es app, ni stack, ni superficie declarada)
  // sigue bloqueando: "no conozco el impacto" no es lo mismo que "el impacto es
  // global". `assets/custom.json` NO vale para este caso: `assets/` quedo
  // declarado como superficie compartida (SHARED_SURFACES) y clasifica `full`
  // — por eso ese par antes rompia este test cuando el registro crecio.
  assert.throws(() => {
    assertKnownAppScope(classifyAppScope(['pnpm-lock.yaml', 'oracle/fixture.bin']));
    executions++;
  }, /Identificar consumidores/);
  assert.equal(executions, 0);
  // La superficie declarada NO es desconocida (el fix que reactiva este test):
  assert.equal(classifyAppScope(['assets/custom.json']).mode, 'full');
});

test('un contrato ilegible no concede autoridad para ejecutar todas las apps', () => {
  assert.equal(classifyAppScope(['package.json'], () => ['{}', '{bad']).mode, 'unknown');
});

test('la comparación usa los commits solicitados, incluso si HEAD apunta a otro', () => {
  const scope = inspectAppScope('base', 'candidate', (args) => {
    if (args.at(-1) === 'base^{commit}') return 'base-sha\n';
    if (args.at(-1) === 'candidate^{commit}') return 'candidate-sha\n';
    if (args[0] === 'merge-base') return '';
    assert.deepEqual(args.slice(-3), ['base-sha', 'candidate-sha', '--']);
    return 'apps/gv-agenda/tests/a.mjs\0';
  });
  assert.equal(scope.source, 'explicit');
  assert.deepEqual(scope.apps, ['gv-agenda']);
  assert.equal(inspectAppScope('missing', 'HEAD', () => null).mode, 'unknown');
});

test('un contrato de validación solo selecciona las apps cuyas entradas cambiaron', () => {
  const before = JSON.stringify({ version: 1, naDeclarations: { existing: { build: 'a' } } });
  const after = JSON.stringify({
    version: 1,
    naDeclarations: { existing: { build: 'a' }, forge: { build: 'b' } },
  });
  const scope = classifyAppScope(['config/app-validation-contracts.json'], () => [before, after]);
  assert.deepEqual(scope.apps, ['forge']);
  assert.equal(scope.mode, 'apps');
});

test('los metadatos generados y los scripts de salud no afectan apps; dependencias compartidas sí', () => {
  const before = JSON.stringify({ scripts: { test: 'node --test' }, dependencies: { x: '1' } });
  const after = JSON.stringify({
    scripts: { test: 'node --test', 'apps:health': 'health' },
    dependencies: { x: '1' },
  });
  assert.equal(classifyAppScope(['package.json'], () => [before, after]).mode, 'none');
  assert.equal(
    classifyAppScope(['package.json'], () => [before, after.replace('"1"', '"2"')]).mode,
    'full',
  );
  assert.equal(
    classifyAppScope(['assets/tokens.json'], () => [
      '{"meta":{"generated":"a"},"tokens":{"x":1}}',
      '{"meta":{"generated":"b"},"tokens":{"x":1}}',
    ]).mode,
    'none',
  );
});

test('el rango incluye cambios locales de apps sin ampliar por documentación local', () => {
  const scope = inspectAppScope(
    'base',
    'HEAD',
    (args) => {
      if (args[0] === 'rev-parse') return args.at(-1) === 'base^{commit}' ? 'base-sha' : 'head-sha';
      if (args[0] === 'merge-base') return '';
      if (args[0] === 'ls-files') return 'apps/b/smoke.test.js\0';
      if (args.includes('base-sha')) return 'apps/a/server.js\0';
      return 'docs/guide.md\0';
    },
    () => null,
  );
  assert.equal(scope.mode, 'apps');
  assert.deepEqual(scope.apps, ['a', 'b']);
});

test('la configuracion de tooling del stack tiene mapa de impacto declarado', () => {
  // Sin declaracion, el gate ABORTA antes de correr ningun check (alcance
  // desconocido): un archivo de tooling no puede dejar el push sin salida.
  for (const path of ['.deadcode-baseline.txt', 'knip.json']) {
    const scope = classifyAppScope([path]);
    assert.equal(scope.mode, 'none', `${path} debe quedar clasificado como sin impacto en apps`);
  }
});

test('una rama nueva usa una base única y comprobable sin acortar el rango al último commit', () => {
  const head = 'a'.repeat(40);
  const fork = 'b'.repeat(40);
  const record = ['refs/heads/fix/x', head, 'refs/heads/fix/x', '0'.repeat(40)].join(' ');
  const read = (args: string[]) => {
    if (args[0] === 'merge-base') {
      assert.deepEqual(args, ['merge-base', '--all', 'refs/remotes/origin/develop', head]);
      return fork;
    }
    return args.includes('HEAD') ? head : 'refs/remotes/origin/develop';
  };
  assert.equal(firstPushBase(record, read), fork);
  assert.equal(firstPushBase(record.replace('0'.repeat(40), fork), read), undefined);
  assert.equal(firstPushBase(record.replace(head, fork), read), undefined);
  assert.equal(firstPushBase(record + '\n' + record, read), undefined);
  assert.equal(firstPushBase(record.replace('refs/heads/fix/x', 'refs/tags/v1'), read), undefined);
  for (const value of [null, fork + '\n' + head]) {
    assert.throws(
      () => firstPushBase(record, (args) => (args.includes('HEAD') ? head : value)),
      /base única/,
    );
  }
  assert.equal(
    firstPushBase(record, (args) => {
      if (args.includes('HEAD')) return head;
      if (args[0] !== 'merge-base') return null;
      assert.equal(args[2], 'refs/remotes/origin/main');
      return fork;
    }),
    fork,
  );
});

test('dos verificaciones del mismo checkout no corren juntas ni se aceptan como verdes', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gv-prepush-'));
  const release = await acquirePrepushLock(dir);
  try {
    await assert.rejects(acquirePrepushLock(dir), /Ya hay un pre-push/);
    const other = await acquirePrepushLock(join(dir, 'other'));
    other();
  } finally {
    release();
  }
  const repeat = await acquirePrepushLock(dir);
  repeat();
});
