/** Bootstrap only the UI. No package installs, registration or process launches. */
import { copyFileSync, mkdirSync, writeFileSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const root = resolve(import.meta.dirname, '../..');
const icon =
  'assets/brand/gentle-vanguard/v2/raster/official/derived/gv-icon-official-transparent.png';

export function createNative(id: string, title: string, parent = join(root, 'apps')) {
  if (
    id.length > 48 ||
    !/^gv-[a-z][a-z0-9-]*$/.test(id) ||
    id.endsWith('-') ||
    id.includes('--') ||
    !/^[\p{L}\p{N}][\p{L}\p{N} .-]{0,47}$/u.test(title) ||
    title.trim() !== title
  )
    throw Error('Usá un identificador gv-nombre y un título de hasta 48 caracteres.');
  const app = join(realpathSync(parent), id);
  mkdirSync(app); // exclusive, including case-insensitive filesystems
  const put = (name: string, body: string) =>
    writeFileSync(join(app, name), body.trim() + '\n', { flag: 'wx' });
  const json = (name: string, data: unknown) => put(name, JSON.stringify(data, null, 2));
  mkdirSync(join(app, 'src'));
  mkdirSync(join(app, 'public', icon, '..'), { recursive: true });
  copyFileSync(join(root, icon), join(app, 'public', icon));
  copyFileSync(
    join(root, 'apps/command-center/public/favicon.svg'),
    join(app, 'public/favicon.svg'),
  );
  json('package.json', {
    name: '@gentle-vanguard/' + id,
    version: '0.1.0',
    private: true,
    type: 'module',
    scripts: {
      dev: 'vite --host 127.0.0.1',
      typecheck: 'tsc --noEmit',
      build: 'tsc --noEmit && vite build',
      test: 'node --import tsx ../../src/design/native-smoke.ts',
    },
    dependencies: {
      '@gentle-vanguard/design-system': 'link:../../packages/gv-design-system',
      react: '^19.3.1',
      'react-dom': '^19.3.1',
    },
    devDependencies: {
      '@types/react': '^19.3.0',
      '@types/react-dom': '^19.3.0',
      vite: '^8.2.2',
      typescript: '^6.0.3',
    },
  });
  json('tsconfig.json', {
    compilerOptions: {
      target: 'ES2022',
      module: 'ESNext',
      moduleResolution: 'Bundler',
      jsx: 'react-jsx',
      strict: true,
      skipLibCheck: true,
      noEmit: true,
      types: ['vite/client'],
    },
    include: ['src'],
  });
  put(
    'vite.config.ts',
    `import { defineConfig } from 'vite';
export default defineConfig({ resolve: { dedupe: ['react','react-dom'] }, server:{fs:{allow:['.','../../packages/gv-design-system']}} });`,
  );
  json('public/manifest.webmanifest', {
    name: title,
    short_name: title,
    start_url: '/',
    display: 'standalone',
    icons: [{ src: '/favicon.svg', sizes: 'any', type: 'image/svg+xml' }],
  });
  put(
    'index.html',
    `<!doctype html>
<html lang="es" data-theme="dark">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <script>
    try {
      if (localStorage.getItem('gv-cc-theme') === 'light') document.documentElement.dataset.theme = 'light';
      const lang = localStorage.getItem('gv-cc-lang');
      if (['en','pt'].includes(lang)) document.documentElement.lang = lang;
    } catch { /* Los valores iniciales permiten usar la app sin almacenamiento. */ }
  </script>
  <link rel="icon" href="/favicon.svg">
  <link rel="manifest" href="/manifest.webmanifest">
  <title>${title} · GentleVanguard</title>
</head>
<body><div id="root"><h1>${title}</h1><noscript>Activá JavaScript para usar la aplicación.</noscript></div>
<script type="module" src="/src/main.tsx"></script></body></html>`,
  );
  put(
    'src/main.tsx',
    `import '@gentle-vanguard/design-system/fonts.css';
import '@gentle-vanguard/design-system/shell.css';
import '@gentle-vanguard/design-system/tokens.css';
import '../../../packages/gv-design-system/browser/back-to-top';
import './app.css';
import '../../../packages/gv-design-system/src/shell/interactions.css';
import { createRoot } from 'react-dom/client';
import { EmptyState, Shell, useShellI18n } from '@gentle-vanguard/design-system/react/shell';

function Workspace() {
  const { t } = useShellI18n();
  return <section aria-labelledby="title">
    <h1 id="title">${title}</h1>
    <EmptyState>{t('empty')}</EmptyState>
  </section>;
}

createRoot(document.getElementById('root')!).render(
  <Shell appName="${title}" navItems={[]} translations={{
    empty:{es:'Todavía no hay elementos.',en:'No items yet.',pt:'Ainda não há itens.'},
    'footer.local':{es:'Espacio de trabajo',en:'Workspace',pt:'Espaço de trabalho'}
  }}><Workspace /></Shell>
);`,
  );
  put(
    'src/app.css',
    `body { margin: 0; }
.gv-app-shell { display: flex; flex-direction: column; }
.gv-topbar-inner { justify-content: space-between; flex-wrap: wrap; }
.gv-brand { max-width: 100%; flex-wrap: wrap; }
.gv-shell-context small { white-space: normal; overflow-wrap: anywhere; color: var(--gv-text-secondary); }
.gv-shell-controls { margin-left: auto; }
.gv-icon-btn { width: 44px; height: 44px; color: var(--gv-text-secondary); }
.gv-lang-dropdown-menu button { min-height: 44px; }
main { flex: 1; width: min(calc(100% - 40px), var(--gv-content-max-width,1180px)); margin: 0 auto; padding-block: 48px; }
h1 { font: 700 clamp(1.5rem,4vw,2.5rem)/1.2 var(--gv-font-display); overflow-wrap: anywhere; }
p, .gv-footer { color: var(--gv-text-secondary); }
.gv-footer-inner { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; }
@media (prefers-reduced-motion: reduce) { .gv-icon-btn { transition: none; } }`,
  );
  put(
    'DESIGN.md',
    `# ${title}

Aplicación nativa GV. Usa Shell del sistema de diseño. Antes de publicar, adjuntá capturas reales
en ambos temas y verificá los estados vacío, carga, error y contenido con datos de prueba.
Guía en [identidad y experiencia](../../docs/design/native-shell.md).`,
  );
  put(
    'README.md',
    `# ${title}

Desde esta carpeta ejecutá pnpm install --ignore-workspace y luego pnpm dev.
Para validar, ejecutá pnpm build y pnpm test desde la raíz de esta app.
Registrá el puerto y el ciclo de vida en el stack antes de habilitarla en Command Center.`,
  );
  return app;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  console.log(createNative(process.argv[2] ?? '', process.argv[3] ?? ''));
