import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';

// Only transfer selected blobs. Never connect the standalone object database to the stack.
const root = process.cwd();
const apply = process.argv.includes('--apply');
const base = 'f2b90f7c26c62bf5c339161f16a4e097f13683fe';
const deckRelease = 'f194b7c7bf91c64eb0154e27f4e71b4aa559239d';
const maxBuffer = 64 * 1024 * 1024;
function git(cwd: string, args: string[], input?: string, index?: string) {
  return execFileSync('git', args, {
    windowsHide: true,
    maxBuffer,
    cwd,
    input,
    encoding: 'utf8',
    env: index ? { ...process.env, GIT_INDEX_FILE: index } : process.env,
  }).trimEnd();
}
const selected = process.argv.slice(2).filter((x) => !x.startsWith('--'));
if (process.argv.slice(2).some((x) => !['--apply', 'gv-agenda', 'gv-music', 'gv-deck'].includes(x)))
  throw Error('Uso: npm run apps:private -- [--apply] [gv-music|gv-agenda|gv-deck]');
if (process.env.GIT_DIR || process.env.GIT_WORK_TREE || process.env.GIT_INDEX_FILE)
  throw Error('Ejecutá fuera de hooks, sin variables Git de otro repo.');
for (const name of ['Music', 'Agenda', 'Deck']) {
  const id = 'gv-' + name.toLowerCase();
  if (selected.length && !selected.includes(id)) continue;
  const dest = resolve(root, '..', 'GV-' + name);
  const deck = name === 'Deck',
    music = name === 'Music';
  const prefix = 'apps/' + id + '/' + (deck ? 'source/' : '');
  const ds = 'packages/gv-design-system/';
  if (!existsSync(join(dest, '.git')) || git(dest, ['status', '--porcelain']))
    throw Error(id + ' requiere un repo independiente limpio');
  const head = git(dest, ['rev-parse', 'HEAD']);
  const branch = git(dest, ['branch', '--show-current']);
  if (branch !== 'main' && !(deck && branch === 'codex/gv-deck'))
    throw Error(id + ' revisá la rama activa');
  if (git(root, ['diff', '--name-only', '--', prefix, ...(music ? [ds] : [])]))
    throw Error('Hay cambios sin preparar en ' + id);
  const files = new Map<string, string>();
  const blobs = new Set<string>();
  const generated = new Map<string, string>();
  // Preserve the original bytes only for unchanged files reformatted on initial import.
  const baseline: Record<string, string> = deck
    ? JSON.parse(git(root, ['show', ':apps/gv-deck/format-baseline.json']))
    : {};
  const originals: string[] = [];
  for (const line of git(root, ['ls-files', '-s', '--', prefix, ...(music ? [ds] : [])]).split(
    '\n',
  )) {
    const [meta, path] = line.split('\t');
    const [mode, hash, stage] = meta.split(' ');
    if (!path || stage !== '0' || !/^100(644|755)$/.test(mode)) throw Error(line);
    let file = path.slice(prefix.length);
    if (path.startsWith(ds)) {
      const part = path.slice(ds.length);
      if (
        !/^(browser\/back-to-top.ts|dist\/((fonts|tokens|shell)\.css|fonts\/[\w-]+\.woff2))$/.test(
          part,
        )
      )
        continue;
      file = 'src/design/' + part.replace(/^(dist|browser)\//, '');
    } else if (!deck) {
      if (file === 'package.json') {
        const pkg = JSON.parse(git(root, ['show', ':' + path]));
        if (music) {
          delete pkg.dependencies['@gentle-vanguard/design-system'];
          // npm has no workspace lock here. Tauri requires the Rust and JS minors to match.
          for (const [js, rust] of Object.entries({
            api: 'tauri',
            'plugin-dialog': 'tauri-plugin-dialog',
            'plugin-fs': 'tauri-plugin-fs',
          })) {
            const lock = git(root, ['show', ':' + prefix + 'src-tauri/Cargo.lock']);
            const version = lock.split('name = "' + rust + '"\nversion = "')[1]?.split('"')[0];
            if (!version || !/^\d+\.\d+\.\d+$/.test(version)) throw Error('Cargo.lock: ' + rust);
            pkg.dependencies['@tauri-apps/' + js] =
              '~' + version.split('.').slice(0, 2).join('.') + '.0';
          }
          delete pkg.scripts.smoke;
          pkg.scripts.test = 'node --import tsx --test src/*.test.ts';
          pkg.scripts['release:check'] = 'npm run typecheck && npm test && npm run build';
        } else pkg.devDependencies = { playwright: '1.65.1' };
        generated.set(file, JSON.stringify(pkg, null, 2) + '\n');
        continue;
      }
      if (
        !(
          music
            ? /^(src\/.*\.(ts|css)|src-tauri\/.*\.(rs|toml|lock|json|png|ico)|index.html|vite.config.ts|tsconfig.json|public\/(favicon.svg|logo.svg|manifest.webmanifest|assets\/gv-shell.css|assets\/brand\/gentle-vanguard\/v2\/raster\/official\/gv-icon-official.png))$/
            : /^((server|tests|scripts)\/[\w.-]+\.mjs|public\/.+\.(html|js|mjs|css|svg|webp|png|ico|woff2?|webmanifest|json|mp3|wav))$/
        ).test(file)
      )
        continue;
      if (
        [
          'src/main.ts',
          'src/styles.css',
          'src-tauri/tauri.conf.json',
          'server/server.mjs',
        ].includes(file)
      ) {
        generated.set(
          file,
          git(root, ['show', ':' + path])
            .replaceAll('@gentle-vanguard/design-system/', './design/')
            .replace('../../../packages/gv-design-system/browser/', './design/')
            .replace('../../.runtime', '.runtime')
            .replaceAll('pnpm dev', 'npm run dev')
            .replaceAll('pnpm build', 'npm run build') + '\n',
        );
        continue;
      }
    }
    if (/(^|\/)(\.env|\.runtime|data\/)|\.(db|log|pem|jks|key|pfx|keystore)$/i.test(file))
      throw Error(file);
    if (deck && baseline[file] === hash) {
      originals.push(file);
      continue;
    }
    files.set(file, mode + ' ' + hash);
    blobs.add(hash);
  }
  if (!deck) {
    generated.set(
      '.gitignore',
      '.env*\n.runtime/\nnode_modules/\ndist/\n*.log\ndata/\n*.db*\nsrc-tauri/target/\nsrc-tauri/gen/\n',
    );
    generated.set(
      'README.md',
      '# GV ' +
        name +
        '\n\nRepositorio privado. Usá Node.js 24 LTS.\n\n' +
        (music
          ? 'Ejecutá `npm ci` y `npm run dev`. Abrí http://127.0.0.1:1420. Verificá con `npm run release:check`. Para escritorio instalá los requisitos de Tauri 2 y ejecutá `npm run tauri:build`. Usá música propia o licenciada. Configurá tus claves localmente.'
          : 'Ejecutá `npm start` y abrí http://127.0.0.1:4196. Los datos quedan en data/. Hacé una copia con `npm run backup`. Para pruebas ejecutá `npm ci`, `npx playwright install chromium` y `npm test`.') +
        '\n\nMantené el servicio en loopback. No compartas datos ni credenciales.\n',
    );
  }
  if (files.size < 25) throw Error('Exportación incompleta de ' + id);
  const temp = mkdtempSync(join(tmpdir(), 'gv-private-'));
  try {
    const index = join(temp, 'index');
    const idx = (args: string[], input?: string) => git(dest, args, input, index);
    idx(['read-tree', deck ? base : '--empty']);
    if (deck) {
      const patch = 'apps/gv-deck/upstream-tests.patch';
      if (git(root, ['diff', '--name-only', '--', patch])) throw Error('Prepará ' + patch);
      idx(['apply', '--cached', '-'], git(root, ['show', ':' + patch]) + '\n');
    }
    if (originals.length)
      idx(['restore', '--staged', '--source=' + deckRelease, '--', ...originals]);
    if (!deck) idx(['restore', '--staged', '--source=HEAD', '--', 'package-lock.json']);
    for (const [file, content] of generated)
      files.set(file, '100644 ' + git(dest, ['hash-object', '-w', '--stdin'], content));
    const pack = execFileSync('git', ['pack-objects', '--stdout'], {
      windowsHide: true,
      maxBuffer,
      input: [...blobs].join('\n') + '\n',
    });
    execFileSync('git', ['unpack-objects', '-q'], {
      windowsHide: true,
      maxBuffer,
      cwd: dest,
      input: pack,
    });
    idx(
      ['update-index', '--index-info'],
      [...files].map(([file, meta]) => meta + '\t' + file + '\n').join(''),
    );
    const tree = idx(['write-tree']);
    if (tree === git(dest, ['rev-parse', 'HEAD^{tree}'])) {
      if (apply) git(dest, ['config', 'gv.lastExport', head]);
      console.log(id, 'OK', tree);
      continue;
    }
    console.log(idx(['diff', '--cached', '--stat', 'HEAD']));
    if (!apply) {
      process.exitCode = 1;
      continue;
    }
    if (git(dest, ['config', '--local', '--get', 'gv.lastExport']) !== head)
      throw Error('Integrá primero los cambios independientes de ' + id);
    if (idx(['diff', '--cached', '--diff-filter=D', '--name-only', 'HEAD']))
      throw Error('Revisá las bajas manualmente en ' + id);
    if (git(dest, ['rev-parse', 'HEAD']) !== head || git(dest, ['status', '--porcelain']))
      throw Error(id + ' cambió durante la exportación');
    const commit = git(dest, [
      'commit-tree',
      tree,
      '-p',
      head,
      '-m',
      'feat: sync GV ' + name + ' sources',
    ]);
    git(dest, ['merge', '--ff-only', commit]);
    git(dest, ['config', 'gv.lastExport', commit]);
    console.log(id, commit);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}
