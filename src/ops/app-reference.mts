import { execFileSync } from 'node:child_process';
import { usageUpdates } from './app-usage.mts';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const reference = 'docs/referencia-app.md';
const marker = '<!-- gv-app-reference v1 -->';
const privateNames =
  /(\.env|secret|private.key|\.pem|\.key$|\.pfx|\.runtime|credentials|backup|\.db$|\.sqlite|\.log$)/i;
type Entry = { path: string; hash: string; mode: string };
type Git = (args: string[], input?: string) => Buffer;
function runner(cwd: string, index?: string): Git {
  return (args, input) =>
    execFileSync('git', args, {
      cwd,
      input,
      windowsHide: true,
      maxBuffer: 96 * 1024 * 1024,
      env: index ? { ...process.env, GIT_INDEX_FILE: index } : process.env,
    });
}
function entries(git: Git, stack: boolean) {
  return git([
    'ls-files',
    '--stage',
    '-z',
    '--',
    ...(stack ? ['apps', 'packages/gv-design-system', 'config/apps.registry.json'] : ['.']),
  ])
    .toString()
    .split('\0')
    .filter(Boolean)
    .map((line) => {
      const m = line.match(/^(\d+) ([a-f0-9]+) 0\t(.+)$/s);
      if (!m) throw Error('Resolve merge conflicts before updating manuals');
      return { mode: m[1], hash: m[2], path: m[3] };
    });
}
function blobs(git: Git, rows: Entry[]) {
  const ids = [...new Set(rows.filter((x) => x.mode.startsWith('100')).map((x) => x.hash))];
  const map = new Map<string, string>();
  if (!ids.length) return map;
  const data = git(['cat-file', '--batch'], ids.join('\n') + '\n');
  let offset = 0;
  for (const id of ids) {
    const end = data.indexOf(10, offset);
    const [sha, kind, len] = data.subarray(offset, end).toString().split(' ');
    if (
      sha !== id ||
      kind !== 'blob' ||
      !Number.isSafeInteger(+len) ||
      end + Number(len) + 1 >= data.length
    )
      throw Error('Incomplete staged document');
    map.set(
      id,
      data
        .subarray(end + 1, end + 1 + Number(len))
        .toString()
        .replaceAll('\r', ''),
    );
    offset = end + Number(len) + 2;
  }
  return map;
}
function area(path: string) {
  if (/(^|\/)(test[s]?|specs?|__tests__)(\/|$)|\.(test|spec)\.|Tests?\.(cs|kt)$/i.test(path))
    return 'Pruebas';
  if (/\.mdx?$|^docs\//i.test(path)) return 'Documentación';
  if (/android|\.kt$|\.java$/i.test(path)) return 'Android';
  if (/\.cs$|\.rs$|\.csproj$|tauri|windows/i.test(path)) return 'Aplicación de escritorio';
  if (/\.css$|\.html$|\.tsx$|\.vue$|\.xaml$|\.axaml$|^public\//i.test(path))
    return 'Interfaz y recursos';
  if (/server|routes?|api\/|\.rb$/i.test(path)) return 'Servidor e integraciones';
  if (/\.json$|\.ya?ml$|\.toml$|\.lock$|\.props$/i.test(path))
    return 'Configuración y dependencias';
  return 'Otros componentes';
}
function unique(items: string[]) {
  return [...new Set(items)].sort();
}
function clean(s: string) {
  return s
    .replace(/[*\x60]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}
function safe(s: string) {
  return (
    !!s &&
    !privateNames.test(s) &&
    !/https?:|@|[\\/]|[<>{}|[\]\x60]|(?:\d[- ]*){9}|[a-z0-9_-]{36,}/i.test(s) &&
    s.length < 85
  );
}
function commands(pkg: string) {
  const p = JSON.parse(pkg || '{}');
  const names = Object.keys(p.scripts ?? {}).filter(
    (x) =>
      /^(?:start|dev|preview|test|build|lint|check|typecheck|smoke|verify|docs|tauri|android|desktop)(?::[\w.-]+)*$/.test(
        x,
      ) && !privateNames.test(x),
  );
  return {
    version: /^\d+\.\d+\.\d+[-+.\w]*$/.test(p.version) ? p.version : '',
    names: names.sort(),
  };
}
function evidence(git: Git, paths: string[]) {
  const files = paths.filter(
    (f) =>
      !privateNames.test(f) &&
      /^[\w./-]+\.(?:[cm]?[jt]sx?|cs|kt|java|rs|rb|py|go|swift|vue)$/.test(f),
  );
  const notes: string[] = [],
    tests: string[] = [],
    symbols: string[] = [];
  for (let i = 0; i < files.length; i += 50) {
    const diff = git([
      'diff',
      '--cached',
      '--no-ext-diff',
      '--no-textconv',
      '--no-color',
      '--no-renames',
      '-U0',
      '--',
      ...files.slice(i, i + 50),
    ]).toString();
    for (const line of diff.split('\n')) {
      const note = line.match(/^\+\s*(?:\/\/|#|\*)\s*@gv-doc\s+(.+)$/)?.[1];
      if (note && safe(note)) notes.push(clean(note));
      const test = line.match(/^\+\s*(?:test|it)\(\s*['"]([^'"]{6,70})['"]/)?.[1];
      if (test && safe(test)) tests.push(clean(test));
      const symbol = line.match(
        /^(?:@@ .*?@@ |[+-])\s*(?:(?:export|async|public|static|pub|private|default|internal)\s+)*(?:function|class|interface|fun|fn|def|func|enum|struct)\s+([a-zA-Z_]\w{2,34})\b/,
      )?.[1];
      if (symbol && safe(symbol)) symbols.push(symbol);
    }
  }
  return [
    ...unique(notes).map((n) => '- ' + n),
    ...unique(tests)
      .slice(0, 4)
      .map((n) => '- Escenario de prueba · \x60' + n + '\x60'),
    ...unique(symbols)
      .slice(0, 5)
      .map((n) => '- Declaración afectada · \x60' + n + '\x60'),
  ];
}
export function render(
  name: string,
  rows: Entry[],
  content: Map<string, string>,
  changes: string[],
  previous: string,
  context: string,
  evidenceLines: string[] = [],
) {
  const get = (file: string) => content.get(rows.find((x) => x.path === file)?.hash ?? '') ?? '';
  const pkg = commands(get('package.json'));
  const md = [get('README.md'), get('source/README.md')].join('\n').trim();
  const headings = unique([...md.matchAll(/^## (.+)$/gm)].map((m) => clean(m[1])).filter(safe));
  const pages = rows.filter(
    (x) => /^docs\/[\w/-]+\.md$/.test(x.path) && !privateNames.test(x.path),
  );
  const routes: string[] = [],
    cases: string[] = [];
  for (const x of rows) {
    if (privateNames.test(x.path) || !/\.[cm]?[jt]sx?$/.test(x.path)) continue;
    const text = content.get(x.hash);
    if (!text) continue;
    if (area(x.path) === 'Pruebas') {
      for (const m of text.matchAll(/^\s*(?:test|it)\(\s*['"]([^'"\n]{6,84})['"]\s*,/gm))
        if (safe(m[1])) cases.push(clean(m[1]));
    } else {
      for (const m of text.matchAll(
        /^\s*(?:router|app|server|fastify)\.(get|post|put|delete|patch)\(\s*['"](\/[\w/:.-]*)['"]/gm,
      ))
        if (!privateNames.test(m[2]) && !/\d{7}|[a-z0-9_-]{32,}/i.test(m[2]))
          routes.push(m[1].toUpperCase() + ' ' + m[2]);
    }
  }
  const hash = createHash('sha256')
    .update(JSON.stringify([name, context, rows]))
    .digest('hex')
    .slice(0, 16);
  const lines = [marker, '', '# ' + name + ' · Referencia de la aplicación', '', context, ''];
  if (pkg.version) lines.push('Versión declarada en package.json · ' + pkg.version, '');
  if (get('README.md')) lines.push('[Abrir el manual de la aplicación](../README.md)', '');
  if (get('source/README.md'))
    lines.push('[Instalación y primeros pasos](../source/README.md)', '');
  const title = '## Último ajuste registrado';
  const old = previous.split(title + '\n\n')[1]?.split('\n\n')[0];
  const changed = unique(changes.filter((x) => !privateNames.test(x)));
  const counts = new Map<string, number>();
  for (const file of changed) counts.set(area(file), (counts.get(area(file)) ?? 0) + 1);
  const details = [...counts]
    .sort()
    .map(([k, v]) => {
      const names = unique(
        changed
          .filter((f) => area(f) === k)
          .map((f) => f.split('/').at(-1)!)
          .filter((f) => /^[\w.-]{1,30}$/.test(f) && safe(f)),
      );
      const sample = names
        .slice(0, 2)
        .map((n) => '\x60' + n + '\x60')
        .join(', ');
      return '- ' + k + ' · ' + v + (sample ? ' (' + sample + (v > 2 ? ', …' : '') + ')' : '');
    })
    .join('\n');
  const before = [
    ...previous.matchAll(
      /^- \x60(npm run [\w:-]+|(?:GET|POST|DELETE|PATCH|PUT) \/[\w/:.-]*)\x60$/gm,
    ),
  ].map((m) => m[1]);
  const now = [...pkg.names.map((x) => 'npm run ' + x), ...unique(routes)];
  const updates = [
    ...evidenceLines,
    ...now.filter((x) => !before.includes(x)).map((x) => '- Se incorporó ' + code(x)),
    ...before.filter((x) => !now.includes(x)).map((x) => '- Se retiró ' + code(x)),
  ];
  const summary =
    previous.includes('Árbol de referencia · ' + hash) && old
      ? old
      : previous && details
        ? [details, ...updates].join('\n')
        : 'Primera referencia del contenido versionado.';
  lines.push(title, '', summary, '', 'Árbol de referencia · ' + hash, '');
  function list(header: string, items: string[], note = '', limit = 40) {
    if (!items.length) return;
    lines.push('## ' + header, '');
    if (note) lines.push(note, '');
    lines.push(...items.slice(0, limit).map((x) => '- ' + x), '');
    if (items.length > limit)
      lines.push('Se muestran ' + limit + ' de ' + items.length + ' entradas.', '');
  }
  list(
    'Temas del manual',
    headings.map((s) => code(s)),
  );
  const targets = [...get('Makefile').matchAll(/^([a-z][\w-]+):\s*##/gm)].map((m) =>
    code('make ' + m[1]),
  );
  list('Tareas de Make', targets);
  function code(s: string) {
    return '\x60' + s + '\x60';
  }
  list(
    'Comandos del proyecto',
    pkg.names.map((x) => code('npm run ' + x)),
    'Ejecutalos desde la carpeta de la aplicación con sus dependencias instaladas.',
    Infinity,
  );
  const files = rows.map((x) => x.path);
  list(
    'Puntos de entrada',
    files
      .filter((f) =>
        /^(?:start\.sh|stop\.sh|start\.ts|index\.html|Makefile|[^/]+\.slnx?|docker-compose\.ya?ml|compose\.ya?ml)$/.test(
          f,
        ),
      )
      .map(code),
  );
  list(
    'Rutas declaradas',
    unique(routes).map(code),
    'Son rutas literales del código. Su disponibilidad depende de la configuración y los permisos.',
    Infinity,
  );
  list(
    'Comportamientos cubiertos por pruebas',
    unique(cases).map(code),
    'Son escenarios declarados. El resultado se comprueba al ejecutar las pruebas.',
    15,
  );
  list(
    'Documentos relacionados',
    pages.map((x) => '[' + x.path.slice(5, -3) + '](' + x.path.slice(5) + ')'),
  );
  return lines.join('\n');
}
function generate(git: Git, stack: boolean, onlyChanged: boolean, label: string) {
  if (
    onlyChanged &&
    stack &&
    !git([
      'diff',
      '--cached',
      '--name-only',
      '--',
      'apps',
      'packages/gv-design-system',
      'config/apps.registry.json',
    ]).length
  )
    return new Map<string, string>();
  const all = entries(git, stack);
  const paths = git(['diff', '--cached', '--name-only', '--no-renames', '-z'])
    .toString()
    .split('\0')
    .filter(Boolean);
  const scopes = stack
    ? unique(all.map((x) => x.path.match(/^apps\/[\w-]+\//)?.[0] ?? '').filter(Boolean))
    : [''];
  const configs = all.filter((x) => x.path === 'config/apps.registry.json' && stack);
  const registry = JSON.parse(blobs(git, configs).get(configs[0]?.hash) ?? '{"apps":[]}').apps as {
    dir: string;
    name: string;
    scope: string;
    ports?: number[];
  }[];
  const results = new Map<string, string>();
  for (const dir of scopes) {
    const app = registry.find((a) => a.dir + '/' === dir);
    const music = dir === 'apps/gv-music/';
    const shared = (f: string) =>
      music &&
      /^packages\/gv-design-system\/(?:browser\/back-to-top\.ts|dist\/(?:fonts\/|(?:fonts|tokens|shell)\.css))/.test(
        f,
      );
    const affected = paths.filter((p) => p.startsWith(dir) || shared(p));
    if (onlyChanged && !affected.length && !paths.includes('config/apps.registry.json')) continue;
    const rows = all
      .filter((x) => x.path !== dir + reference && (x.path.startsWith(dir) || shared(x.path)))
      .map((x) => ({ ...x, path: x.path.slice(x.path.startsWith(dir) ? dir.length : 0) }));
    if (!rows.length) continue;
    const prev = all.find((x) => x.path === dir + reference);
    const wanted = rows.filter(
      (x) =>
        !privateNames.test(x.path) &&
        (/^(README\.md|source\/README\.md|Makefile|package\.json)$/.test(x.path) ||
          (/(?:^|\/)(?:server|routes?|api|tests?|__tests__)(?:[./]|$)|\.(test|spec)\./i.test(
            x.path,
          ) &&
            /\.[cm]?[jt]sx?$/.test(x.path))),
    );
    const data = blobs(git, prev ? [...wanted, prev] : wanted);
    const old = prev ? data.get(prev.hash) : '';
    if (prev && (!old || !old.startsWith(marker)))
      throw Error('Manual existente protegido: ' + dir + reference);
    const group = !stack
      ? 'Edición independiente.'
      : app?.scope === 'client'
        ? 'Aplicación de cliente en Sandbox.'
        : app
          ? 'Aplicación nativa de GentleVanguard.'
          : 'Componente de GentleVanguard.';
    const ports = app?.ports?.filter(Number.isInteger);
    const context = group + (ports?.length ? '\n\nPuertos declarados · ' + ports.join(', ') : '');
    const doc = render(
      app?.name ?? (dir ? dir.split('/')[1] : label),
      rows,
      data,
      affected
        .filter((x) => x !== dir + reference)
        .map((x) => (x.startsWith(dir) ? x.slice(dir.length) : x)),
      old ?? '',
      context,
      prev ? evidence(git, affected) : [],
    );
    if (old !== doc) results.set(dir + reference, doc);
  }
  return results;
}
export function addExport(cwd: string, index: string, label: string) {
  const git = runner(cwd, index);
  const previous = git(['ls-tree', 'HEAD', '--', reference]).toString().trim();
  if (previous) git(['update-index', '--index-info'], previous.replace(' blob ', ' ') + '\n');
  for (const [file, value] of generate(git, false, false, label)) {
    const hash = git(['hash-object', '-w', '--stdin'], value).toString().trim();
    git(['update-index', '--add', '--cacheinfo', '100644,' + hash + ',' + file]);
  }
}
export function sync(cwd: string, mode: string, standalone = '') {
  const git = runner(cwd);
  const changes = generate(git, !standalone, mode === '--staged', standalone);
  if (mode === '--check') {
    if (changes.size) throw Error('Referencias pendientes: ' + [...changes.keys()].join(', '));
    return;
  }
  if (mode !== '--staged' && mode !== '--sync') throw Error('Use --sync, --check or --staged');
  writeDocs(cwd, git, changes);
}
function writeDocs(cwd: string, git: Git, changes: Map<string, string>) {
  for (const file of changes.keys()) {
    const path = resolve(cwd, file);
    for (let dir = dirname(path); dir !== cwd; dir = dirname(dir)) {
      if (dir === dirname(dir) || (existsSync(dir) && lstatSync(dir).isSymbolicLink()))
        throw Error(file);
    }
    if (
      existsSync(path) &&
      (lstatSync(path).isSymbolicLink() ||
        git(['diff', '--name-only', '--', file]).length ||
        !git(['ls-files', '--', file]).length)
    )
      throw Error('Cambios locales protegidos en ' + file);
  }
  if (!changes.size) return;
  for (const [file, value] of changes) {
    const path = resolve(cwd, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, value);
  }
  git(['add', '--', ...changes.keys()]);
  console.log('Referencias actualizadas: ' + [...changes.keys()].join(', '));
}
export async function updateDocs(
  cwd: string,
  mode: string,
  standalone = '',
  ask?: Parameters<typeof usageUpdates>[2],
) {
  if (mode === '--staged' || mode === '--sync') {
    const git = runner(cwd);
    const before = git(['write-tree']).toString();
    const changes = await usageUpdates(git, standalone, ask);
    if (before !== git(['write-tree']).toString())
      throw Error('Cambió el índice durante la redacción. Volvé a intentarlo.');
    writeDocs(cwd, git, changes);
  }
  sync(cwd, mode, standalone);
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url)
  await updateDocs(process.cwd(), process.argv[2], process.argv[3]);
