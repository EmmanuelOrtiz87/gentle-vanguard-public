import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'smol-toml';
import { pathToFileURL } from 'node:url';
import { runSync } from '../core/run-command.js';

// Read the release inputs at fixed revisions. Deck's lock lives in the product tree.
function git(repo: string, ...args: string[]) {
  const result = runSync('git', ['-C', repo, ...args], {
    timeout: 15000,
    maxBuffer: 16 * 1024 * 1024,
  });
  if (result.status !== 0 || result.error) throw Error('No se pudo leer la revisión de ' + repo);
  return result.stdout.trimEnd();
}
type Crate = { name: string; version: string; source?: string; checksum?: string };
export function rustEvidence(manifest: string, patch: string, lock: string) {
  const root = parse(manifest) as unknown as {
    package: Crate;
    patch: { 'crates-io': { glib: { path: string } } };
  };
  const glib = parse(patch).package as unknown as Crate;
  const list = parse(lock).package as unknown as Crate[];
  if (
    root.patch['crates-io'].glib.path !== 'backports/glib' ||
    glib.name !== 'glib' ||
    !Array.isArray(list)
  )
    throw Error('Revisar parche de glib');
  const local = list.filter((x) => x.source === undefined);
  if (
    local.length !== 2 ||
    ![root.package, glib].every(
      (p) => p.name && p.version && local.some((x) => x.name === p.name && x.version === p.version),
    )
  )
    throw Error('Versiones locales incompatibles');
  const external = list.filter((x) => x.source !== undefined);
  if (
    !external.length ||
    external.some(
      (x) =>
        !x.name || !x.version || !x.source || !x.checksum || !/^[a-f0-9]{64}$/.test(x.checksum),
    )
  )
    throw Error('Procedencia incompleta');
  return {
    name: root.package.name,
    version: root.package.version,
    glib: glib.version,
    packages: list.length,
    declaredChecksums: external.length,
  };
}
export function goCoverage(modules: string, sum: string) {
  const entries = new Set(
    sum
      .split(/\r?\n/)
      .filter((line) => / h1:[A-Za-z0-9+/]{43}=$/.test(line))
      .map((line) => line.split(' h1:')[0]),
  );
  const used = new Set(
    modules
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean),
  );
  if (!used.size) throw Error('Sin evidencia de compilación');
  return { used: used.size, missing: [...used].filter((line) => !entries.has(line)).length };
}
function checkGo(stack: string) {
  const dirs = [
    'demos/shared/task-tracker',
    'tests/go-tests',
    'scripts/utilities/model-router-tui',
  ];
  return dirs.map((dir) => {
    if (git('.', 'status', '--porcelain', '--', dir) || git('.', 'rev-parse', 'HEAD') !== stack)
      throw Error('Se requiere un módulo Go limpio');
    const run = (...args: string[]) =>
      runSync('go', ['-C', dir, ...args], {
        timeout: 45000,
        maxBuffer: 4 * 1024 * 1024,
        env: { GOPROXY: 'off', GOWORK: 'off', GOTOOLCHAIN: 'local', GOFLAGS: '' },
      });
    const output = run(
      'list',
      '-mod=readonly',
      '-deps',
      '-test',
      '-f',
      '{{with .Module}}{{if .Main}}@main{{else}}{{.Path}} {{.Version}}{{end}}{{end}}',
      './...',
    );
    if (output.status !== 0 || output.error || !output.stdout.split(/\r?\n/).includes('@main'))
      return { dir, status: 'unavailable', fullGraph: false };
    const text = output.stdout
      .split(/\r?\n/)
      .filter((line) => line !== '@main')
      .join('\n')
      .trim();
    const coverage = text
      ? goCoverage(text, readFileSync(join(dir, 'go.sum'), 'utf8'))
      : { used: 0, missing: 0 };
    const full = run('list', '-mod=readonly', '-m', 'all');
    const total =
      full.status === 0 && full.stdout.trim() ? full.stdout.trim().split(/\r?\n/).length : null;
    return {
      dir,
      ...coverage,
      graphNodes: total,
      fullGraph: total !== null && total >= coverage.used + 1,
      status: coverage.missing ? 'missing' : 'observed',
    };
  });
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.length !== 2) throw Error('Usage: npm run deps:products');
  const stack = git('.', 'rev-parse', 'HEAD');
  const deck = git('../GV-Deck', 'rev-parse', 'HEAD');
  const go = checkGo(stack);
  const rust = ['apps/gv-music/src-tauri', 'apps/gv-deck/source/ui/bootstrapper'].map((dir, i) => {
    const repo = i ? '../GV-Deck' : '.';
    const ref = i ? deck : stack;
    const prefix = i ? 'ui/bootstrapper' : dir;
    const read = (file: string) => git(repo, 'show', ref + ':' + prefix + '/' + file);
    const lockBlob = git(repo, 'rev-parse', ref + ':' + prefix + '/Cargo.lock');
    if (i) {
      const patch = git('.', 'show', stack + ':apps/gv-deck/upstream-tests.patch');
      const match =
        /^diff --git a\/ui\/bootstrapper\/Cargo\.lock b\/ui\/bootstrapper\/Cargo\.lock\r?\nindex [\da-f]+\.\.([\da-f]{7,40}) /m.exec(
          patch,
        );
      if (!match || !lockBlob.startsWith(match[1])) throw Error('Revisar base de Deck');
      for (const file of ['Cargo.toml', 'backports/glib/Cargo.toml'])
        if (
          git('.', 'rev-parse', stack + ':' + dir + '/' + file) !==
          git(repo, 'rev-parse', ref + ':' + prefix + '/' + file)
        )
          throw Error('Manifiesto de Deck divergente');
    }
    return {
      lockBlob,
      ...rustEvidence(read('Cargo.toml'), read('backports/glib/Cargo.toml'), read('Cargo.lock')),
    };
  });
  console.log(JSON.stringify({ stack, deck, go, rust }));
  if (go.some((item) => item.status !== 'observed' || !item.fullGraph)) process.exitCode = 1;
}
