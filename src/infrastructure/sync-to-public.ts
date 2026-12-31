#!/usr/bin/env tsx
import { assertApprovedArtifact } from '../web-presence/approval.js';
import {
  isExcludedPath,
  PUBLIC_DOC_DIRECTORIES,
  PUBLIC_VISUAL_ASSETS,
} from '../installer/payload.js';
import {
  removePrivatePublicSources,
  syncPublicEditorialSources,
} from './public-source-boundary.js';
import { syncPublicDependabot } from './public-dependabot.js';
/**
 * sync-to-public.ts — Sync changes from private repo to public repo.
 *
 * TS migration of scripts/utilities/ops/DEPLOYMENT/sync-to-public.ps1
 * (original deleted in commit 8d6ed7dd without a TS replacement — this file
 * closes that migration gap).
 *
 * Default target repo: `gentlevanguard/gentlevanguard.github.io` (URL de marca,
 * GitHub Pages activo). Override via --public-repo-slug or PUBLIC_REPO_SLUG
 * env var for one-off syncs to other targets (e.g. the legacy
 * `EmmanuelOrtiz87/gentle-vanguard-public` mirror).
 *
 * Copies ONLY public-safe files:
 *   - Bootstrap scripts (plain text - needed for onboarding)
 *   - Public documentation (README, LICENSE, docs/, demos/)
 *   - Marketing CMS & presentations (docs/presentations/ — resources-index.html, studios, social assets)
 *   - Example configs (no secrets)
 *   - Pre-built encrypted artifacts (build/protected/)
 *   - Only protected build inputs. Ignored build/public stubs have no verified origin.
 *   - Single installer executable: Gentle-Vanguard.exe
 *   - apps/academy-landing/ — única app que cruza la frontera (ADR-0017.1)
 *
 * Does NOT copy:
 *   - Plain-text scripts, configs, or skills (should be encrypted in protected/)
 *   - Internal documentation
 *   - Any other app under apps/ (ADR-0017: apps are local-first)
 *
 * Usage:
 *   npx tsx src/sync-to-public.ts [--private-repo <path>] [--public-repo <path>]
 *                                 [--public-repo-slug <owner/repo>] [--skip-push]
 */

import * as fs from 'fs';
import { renderDistributionGuides } from './public-distribution-guides.js';
import * as path from 'path';
import { fileURLToPath } from 'node:url';
import { runSync, runNpxTsxSync } from '../core/run-command.js';
import { formatReadback, readbackPublishedTree } from './public-readback.js';

interface SyncOptions {
  privateRepo: string;
  publicRepo: string;
  publicRepoSlug: string;
  skipPush: boolean;
  /** Compatibility flag: corporate root + Academy subpath, one safe public export. */
  landing: boolean;
}

function resolveRoot(startDir: string): string {
  if (process.env.GENTLE_VANGUARD_BASE_DIR) return process.env.GENTLE_VANGUARD_BASE_DIR!;
  let dir = startDir;
  while (dir && !fs.existsSync(path.join(dir, 'config', 'orchestrator.json'))) {
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return dir;
}

function parseArgs(): SyncOptions {
  const args = process.argv.slice(2);
  /**
   * Acepta AMBAS formas: `--flag valor` y `--flag=valor`.
   *
   * Antes solo aceptaba la primera. Con `--public-repo-slug=otro/repo` el flag
   * se ignoraba en silencio y se usaba el default — o sea, en un tool de deploy
   * se publicaba donde uno NO pidio, sin error ni warning. Para un destino, el
   * fallo tiene que ser ruidoso, no silencioso.
   */
  const extract = (name: string): string | undefined => {
    const idx = args.indexOf(name);
    if (idx !== -1 && idx + 1 < args.length) return args[idx + 1];
    const inline = args.find((a) => a.startsWith(`${name}=`));
    if (inline) {
      const value = inline.slice(name.length + 1);
      if (value.length > 0) return value;
      console.warn(`[WARN] ${name}= sin valor; se usara el default`);
    }
    return undefined;
  };

  const resolvedRoot = resolveRoot(process.cwd());
  const privateRepo = extract('--private-repo') || process.env.PRIVATE_REPO || resolvedRoot;

  const publicRepo =
    extract('--public-repo') ||
    process.env.PUBLIC_REPO ||
    path.join(path.dirname(resolvedRoot), 'gentle-vanguard-public');

  return {
    privateRepo,
    publicRepo,
    publicRepoSlug:
      extract('--public-repo-slug') ||
      process.env.PUBLIC_REPO_SLUG ||
      // Default = repo de DISTRIBUCION publica del stack (docs + instalador
      // .exe, sin apps). Es lo que este tool realmente sincroniza.
      //
      // La landing (gentlevanguard.github.io) es un destino DISTINTO con otro
      // layout: sirve el sitio desde la raiz y solo debe recibir
      // apps/academy-landing/. Por eso NO es el default: mandar el stack ahi
      // reemplazaria el sitio de marca. Se usa con --landing, que tiene su
      // propio modo y su propia guardia.
      'EmmanuelOrtiz87/gentle-vanguard-public',
    skipPush: args.includes('--skip-push'),
    landing: args.includes('--landing'),
  };
}

/** The brand repository receives only the unified safe static website. */
const LANDING_SLUG = 'gentlevanguard/gentlevanguard.github.io';

function mkdirp(dir: string): void {
  fs.mkdirSync(dir, { recursive: true });
}

function copyIf(src: string, dst: string, { recurse = false } = {}): void {
  if (!fs.existsSync(src)) return;
  if (recurse) {
    fs.cpSync(src, dst, {
      recursive: true,
      force: true,
      filter: (file) => !isExcludedPath(path.relative(src, file)),
    });
  } else {
    mkdirp(path.dirname(dst));
    fs.copyFileSync(src, dst);
  }
}

function rmIf(p: string, { recurse = false } = {}): void {
  if (!fs.existsSync(p)) return;
  if (recurse) {
    fs.rmSync(p, { recursive: true, force: true });
  } else {
    fs.unlinkSync(p);
  }
}

/** Recursively collect all file paths under a directory (skips node_modules/.git). */
function walkFiles(dir: string): string[] {
  const out: string[] = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.git') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkFiles(full));
    } else {
      out.push(full);
    }
  }
  return out;
}

/**
 * Sync-FilesToBranch — runs file-by-file copy operations for one branch.
 */
export function syncPublicBootstrapEntrypoints(privateRepo: string, targetDir: string): void {
  const entries = {
    'bootstrap.ts': 'src/infrastructure/bootstrap.ts',
    'bootstrap-machine.ts': 'src/infrastructure/bootstrap-machine.ts',
    'setup-multi-machine.ts': 'src/ops/setup-multi-machine.ts',
  };
  // Validate all inputs before replacing any legacy entrypoint.
  for (const source of Object.values(entries)) {
    if (!fs.existsSync(path.join(privateRepo, source))) {
      throw new Error(`Public bootstrap source missing: ${source}`);
    }
  }
  const bootstrapDir = path.join(targetDir, 'scripts', 'gentle-vanguard');
  mkdirp(bootstrapDir);
  for (const [name, source] of Object.entries(entries)) {
    fs.writeFileSync(
      path.join(bootstrapDir, name),
      `#!/usr/bin/env node
// Compatibility entrypoint generated by sync-to-public; implementation stays in src/.
import { fileURLToPath } from 'node:url';
import { runNpxTsxSync } from '../../src/core/run-command.js';
const script = fileURLToPath(new URL('../../${source}', import.meta.url));
const result = runNpxTsxSync(script, process.argv.slice(2), { stdio: 'inherit' });
process.exit(result.status ?? 1);
`,
      'utf8',
    );
  }
}

/** Keep canonical EOL/binary rules without requiring private LFS objects in public clones. */
export function syncPublicGitAttributes(privateRepo: string, targetDir: string): void {
  const rules = fs
    .readFileSync(path.join(privateRepo, '.gitattributes'), 'utf8')
    .split(/\r?\n/)
    .filter((line) => line.trim() && !line.trimStart().startsWith('#'))
    .map((line) => line.replace(/\s+(?:filter|diff|merge)=lfs\b/g, ''));
  fs.writeFileSync(
    path.join(targetDir, '.gitattributes'),
    '# Generated by sync-to-public from canonical EOL and binary rules; no Git LFS required.\n' +
      rules.join('\n') +
      '\n',
    'utf8',
  );
}

export function syncPublicDocDirectories(privateRepo: string, targetDir: string): void {
  const dirs = PUBLIC_DOC_DIRECTORIES.map((dir) => 'docs/' + dir);
  const options = { cwd: privateRepo, maxBuffer: 16 * 1024 * 1024 };
  const tree = runSync('git', ['ls-tree', '-rz', '--name-only', 'HEAD', '--', ...dirs], options);
  if (tree.status !== 0 || !tree.stdout) throw Error('Cannot enumerate committed public docs');
  const clean = runSync('git', ['diff', '--quiet', 'HEAD', '--', ...dirs], options);
  if (clean.status !== 0) throw Error('Commit public documentation changes before exporting');
  const committed = new Set(tree.stdout.split('\0'));
  for (const dir of dirs) {
    const src = path.join(privateRepo, dir);
    if (!fs.existsSync(src)) continue;
    fs.cpSync(src, path.join(targetDir, dir), {
      recursive: true,
      filter(file) {
        if (isExcludedPath(path.relative(src, file))) return false;
        const stat = fs.lstatSync(file);
        return (
          stat.isDirectory() ||
          (stat.isFile() &&
            committed.has(path.relative(privateRepo, file).split(path.sep).join('/')))
        );
      },
    });
  }
}

function assertFreshPublicPath(targetDir: string): void {
  if (fs.lstatSync(path.join(targetDir, 'public'), { throwIfNoEntry: false })) {
    throw Error('Inherited public/ entry. Use a fresh product destination.');
  }
}

export function syncPublicBuildArtifacts(buildDir: string, targetDir: string): void {
  if (fs.existsSync(path.join(buildDir, 'protected'))) {
    rmIf(path.join(targetDir, 'protected'), { recurse: true });
    copyIf(path.join(buildDir, 'protected'), path.join(targetDir, 'protected'), { recurse: true });
  }
}

function syncFilesToBranch(opts: SyncOptions, targetDir: string): void {
  const { privateRepo } = opts;
  const buildDir = path.join(privateRepo, 'build');
  const distDir = path.join(privateRepo, 'dist');

  console.log(`  ── populating ${targetDir} ──`);

  // Brand site: corporate root + /academy/, generated by the shared public boundary.
  if (opts.landing) {
    const prepared = runNpxTsxSync('apps/corporate-web/scripts/prepare-pages.ts', [], {
      cwd: privateRepo,
      timeout: 120000,
    });
    if (prepared.status !== 0) throw Error(prepared.stderr || prepared.stdout);
    const artifact = JSON.parse(prepared.stdout).destination;
    const qa = runNpxTsxSync('src/web-presence/gate.ts', [artifact], {
      cwd: privateRepo,
      timeout: 900000,
      maxBuffer: 8 * 1024 * 1024,
    });
    console.log(qa.stdout);
    if (qa.status !== 0) throw Error(qa.stderr || qa.stdout);
    assertApprovedArtifact(artifact);
    const inventory = JSON.parse(fs.readFileSync(artifact + '.json', 'utf8'));
    for (const file of inventory.files) {
      const destination = path.join(targetDir, file.path);
      mkdirp(path.dirname(destination));
      fs.copyFileSync(path.join(artifact, file.path), destination);
    }
    return;
  }

  assertFreshPublicPath(targetDir);
  // Preserve public CLI paths while executing the canonical, relocated modules.
  syncPublicBootstrapEntrypoints(privateRepo, targetDir);
  syncPublicGitAttributes(privateRepo, targetDir);

  // 1. Public root docs
  copyIf(path.join(privateRepo, 'README-PUBLIC.md'), path.join(targetDir, 'README.md'));
  copyIf(path.join(privateRepo, 'LICENSE'), path.join(targetDir, 'LICENSE'));
  copyIf(path.join(privateRepo, 'CONTRIBUTING.md'), path.join(targetDir, 'CONTRIBUTING.md'));
  if (fs.existsSync(path.join(privateRepo, 'SECURITY.md'))) {
    copyIf(path.join(privateRepo, 'SECURITY.md'), path.join(targetDir, 'SECURITY.md'));
  } else if (fs.existsSync(path.join(privateRepo, 'docs', 'SECURITY.md'))) {
    copyIf(path.join(privateRepo, 'docs', 'SECURITY.md'), path.join(targetDir, 'SECURITY.md'));
  }
  copyIf(path.join(privateRepo, 'CHANGELOG.md'), path.join(targetDir, 'CHANGELOG.md'));
  copyIf(path.join(privateRepo, 'BUILD-README.md'), path.join(targetDir, 'BUILD-README.md'));
  copyIf(path.join(privateRepo, 'INSTALLATION.md'), path.join(targetDir, 'INSTALLATION.md'));

  // 2. Public docs dir
  rmIf(path.join(targetDir, 'docs'), { recurse: true });
  mkdirp(path.join(targetDir, 'docs'));
  syncPublicDocDirectories(privateRepo, targetDir);
  // El archivo historico de marketing NO se publica: son playbooks superados
  // (2026-09) con claims y estados que ya no son vigentes. El propio
  // docs/marketing/archive/README.md lo marca como material que no debe leerse
  // ni copiarse a campanas. Publicarlo seria contraproducente.
  rmIf(path.join(targetDir, 'docs/marketing/archive'), { recurse: true });
  rmIf(path.join(targetDir, 'docs/presentations/public-presence.html'));
  // Public architecture and publication guidance. Keep the technical reference
  // explicit so README links remain valid without exposing internal docs.
  for (const file of [
    'docs/technical/STACK-DOCUMENTATION.md',
    'docs/REPOSITORY-PUBLICATION.md',
    ...PUBLIC_VISUAL_ASSETS,
  ]) {
    copyIf(path.join(privateRepo, file), path.join(targetDir, file));
  }
  const refDir = path.join(targetDir, 'docs', 'reference');
  mkdirp(refDir);
  for (const f of [
    'docs/reference/ARCHITECTURE.md',
    'docs/ROADMAP.md',
    'docs/reference/SKILL-ORGANIZATION.md',
    'docs/reference/SKILL-RESOLVER-PROTOCOL.md',
    'docs/reference/SUBAGENT-ARCHITECTURE.md',
    'docs/reference/PLUGIN-ARCHITECTURE.md',
    'docs/reference/REAL-TOKEN-TRACKING.md',
  ]) {
    copyIf(path.join(privateRepo, f), path.join(refDir, path.basename(f)));
  }
  if (fs.existsSync(path.join(privateRepo, 'docs', 'architecture', 'README.md'))) {
    mkdirp(path.join(targetDir, 'docs', 'architecture'));
    copyIf(
      path.join(privateRepo, 'docs', 'architecture', 'README.md'),
      path.join(targetDir, 'docs', 'architecture', 'README.md'),
    );
  }
  copyIf(
    path.join(privateRepo, 'docs', 'EXAMPLES.md'),
    path.join(targetDir, 'docs', 'EXAMPLES.md'),
  );

  // 3. Example configs
  const exampleDir = path.join(targetDir, 'config');
  rmIf(exampleDir, { recurse: true });
  mkdirp(exampleDir);
  for (const example of [
    'workspace.example.json',
    'workspace.portable.example.json',
    'github-runner.example.json',
    'ai-review.example.json',
  ]) {
    copyIf(path.join(privateRepo, 'config', example), path.join(exampleDir, example));
  }
  copyIf(path.join(privateRepo, 'config', 'README.md'), path.join(exampleDir, 'README.md'));

  syncPublicBuildArtifacts(buildDir, targetDir);

  // 6. Demos
  if (fs.existsSync(path.join(privateRepo, 'demos'))) {
    rmIf(path.join(targetDir, 'demos'), { recurse: true });
    copyIf(path.join(privateRepo, 'demos'), path.join(targetDir, 'demos'), { recurse: true });
  }

  // 6b. Presentation
  copyIf(
    path.join(privateRepo, 'gentle-vanguard-presentation.html'),
    path.join(targetDir, 'gentle-vanguard-presentation.html'),
  );

  // 7. Installer exe — prefer the newest versioned installer (Gentle-Vanguard-Setup-<ver>.exe),
  //    falling back to the legacy unversioned name.
  const releaseVersion = JSON.parse(
    fs.readFileSync(path.join(privateRepo, 'package.json'), 'utf8'),
  ).version;
  const newestInstaller = `Gentle-Vanguard-Setup-${releaseVersion}.exe`;
  if (
    !fs.existsSync(path.join(distDir, newestInstaller)) ||
    !fs.existsSync(path.join(distDir, newestInstaller + '.sha256'))
  ) {
    throw new Error(`Build the current installer and checksum before syncing: ${newestInstaller}`);
  }
  if (fs.existsSync(path.join(distDir, newestInstaller))) {
    for (const old of ['Gentle-Vanguard-Launcher.exe', 'Gentle-Vanguard-Setup.exe']) {
      rmIf(path.join(targetDir, old));
    }
    copyIf(path.join(distDir, newestInstaller), path.join(targetDir, 'Gentle-Vanguard.exe'));
    // Ship the matching checksum alongside the installer when present.
    const shaPath = path.join(distDir, `${newestInstaller}.sha256`);
    if (fs.existsSync(shaPath)) {
      const checksum = fs.readFileSync(shaPath, 'utf8').trim().split(/\s+/)[0];
      fs.writeFileSync(
        path.join(targetDir, 'Gentle-Vanguard.exe.sha256'),
        checksum + '  Gentle-Vanguard.exe\n',
      );
    }
  }

  // 8. Root infra files
  for (const f of ['docker-compose.yml', 'docker-compose.test.yml', 'Dockerfile']) {
    copyIf(path.join(privateRepo, f), path.join(targetDir, f));
  }

  // 9. Cleanup plain-text artifacts
  for (const dir of [
    'scripts/utilities',
    'scripts/monitoring',
    'scripts/security',
    'scripts/git-hooks',
    'scripts/validation',
    'scripts/project',
    'scripts/diagnostics',
    'scripts/docs',
    'scripts/testing',
    'scripts/sre',
    'scripts/core',
  ]) {
    rmIf(path.join(targetDir, dir), { recurse: true });
  }
  if (fs.existsSync(path.join(targetDir, 'scripts'))) {
    for (const f of fs.readdirSync(path.join(targetDir, 'scripts'))) {
      const full = path.join(targetDir, 'scripts', f);
      if (fs.statSync(full).isFile() && f !== 'run-tests-simple.ps1') rmIf(full);
    }
  }
  rmIf(path.join(targetDir, 'skills'), { recurse: true });
  if (fs.existsSync(exampleDir)) {
    for (const f of fs.readdirSync(exampleDir)) {
      if (!/\.example\..*/.test(f) && f !== 'README.md' && f !== 'PSScriptAnalyzerSettings.psd1') {
        rmIf(path.join(exampleDir, f));
      }
    }
  }

  // 9b. Legacy PowerShell scripts are never part of the public distribution:
  // the stack migrated to TypeScript (NORM-TS-001). Remove every .ps1 that
  // survived from previous syncs (bootstrap is shipped as TS in
  // scripts/gentle-vanguard/).
  const ps1Files = walkFiles(targetDir).filter((f) => f.endsWith('.ps1'));
  for (const f of ps1Files) {
    rmIf(f);
  }

  // 9c. Legacy top-level directories that are no longer part of the public
  // distribution. The sync copies an explicit allowlist (docs, protected,
  // public, demos, src, adapters, tests/unit, tests/smoke, scripts/gentle-vanguard,
  // config examples + a few runtime configs). Anything else that survived from
  // previous syncs is stale and must be removed so the public repo stays
  // homologated: no apps, no .ps1, no internal reports/rules/research.
  for (const staleDir of [
    'reports',
    'templates',
    'docs-archive',
    'rules',
    'rules-archive',
    'research',
    'tools',
    'legacy-foundation',
    'openspec',
    'plugins',
    'client',
    'gentle-vanguard',
    '.ft',
    '.cursor',
    '.continue',
    '.engram',
    '.codex',
    '.antigravity',
    '.devcontainer',
    '.cline',
    '.engram-data',
    '.workspace',
    '.windsurf',
    '.event-bus',
  ]) {
    rmIf(path.join(targetDir, staleDir), { recurse: true });
  }
  // 9d. releases/ NO es un directorio stale.
  //
  // `releases/latest-version.json` es el manifiesto de integridad del
  // instalador publicado (version + download_url + sha256). Lo consume
  // `.github/workflows/auto-update.yml` para calcular `minimum_version`, y
  // `releases/*-qualification.json` es la evidencia de verificacion en
  // Windows que acompaña al release.
  //
  // Borrarlos (que es lo que hacia la allowlist anterior) dejaba al
  // auto-updater sin sha256 y con el fallback `minimum_version 3.0.0`. Ya
  // paso antes: ver CHANGELOG "Auto-update integrity" (latest-version.json
  // apuntaba a una version con URL 404 y sha256 vacio).
  //
  // Solo cruzan los JSON: ningun binario pasa por aqui.
  const releasesSrc = path.join(privateRepo, 'releases');
  const releasesDst = path.join(targetDir, 'releases');
  if (fs.existsSync(releasesSrc)) {
    mkdirp(releasesDst);
    for (const file of fs.readdirSync(releasesSrc)) {
      if (file.endsWith('.json')) {
        copyIf(path.join(releasesSrc, file), path.join(releasesDst, file));
      }
    }
  }

  // 9d. Stale root files that are not part of the public allowlist. The sync
  // copies an explicit set of root files (README, LICENSE, CONTRIBUTING,
  // SECURITY, CHANGELOG, BUILD-README, INSTALLATION, docker-compose*, Dockerfile,
  // .gitleaks.toml, package.json, .prettier*, VERSION, pnpm-*, tsconfig.json,
  // config/*.example, installer-manifest.json, runtime configs, presentation,
  // installer exe). Anything else at the root that survived from previous syncs
  // is stale and must be removed.
  for (const staleFile of [
    'README-PUBLIC.md',
    'CLAUDE.md',
    'AGENTS.md',
    'opencode.json',
    'pyproject.toml',
    'renovate.json',
    'skills-lock.json',
    '.cursorrules',
    '.clinerules',
    '.clineignore',
    '.orchestrator-active',
    '.graphifyignore',
    '.eslintrc.json',
    '.eslintignore',
    '.env.example',
    '.env.local.example',
    '.lefthook.yml',
    '.markdownlint.json',
    '.secretlintrc.json',
    '.secretlintignore',
    '.trivyignore',
    '.editorconfig',
    '.npmrc',
    '.nvmrc',
    '.node-version',
  ]) {
    rmIf(path.join(targetDir, staleFile));
  }

  // 10. Public runtime and CI inputs.
  // The public distribution is executable source, but its workflow is deliberately
  // narrower than the private engineering CI.
  rmIf(path.join(targetDir, 'src'), { recurse: true });
  copyIf(path.join(privateRepo, 'src'), path.join(targetDir, 'src'), { recurse: true });
  // Runtime state is local-only and must never cross the publication boundary.
  rmIf(path.join(targetDir, 'src', '.gateguard-state.json'));
  rmIf(path.join(targetDir, 'src', 'security', '.gateguard-state.json'));
  rmIf(path.join(targetDir, '.runtime'), { recurse: true });
  rmIf(path.join(targetDir, '.session'), { recurse: true });
  rmIf(path.join(targetDir, '.telemetry'), { recurse: true });

  // 10a. Workspace package @gentle-vanguard/shared. The root package.json
  // depends on it as workspace:* and src/compression + src/retrieval import
  // it; without the package the public smoke's `pnpm tsc` fails with TS2307
  // (missing module). The approved editorial source closure also crosses;
  // all other workspace packages stay private.
  rmIf(path.join(targetDir, 'packages'), { recurse: true });
  copyIf(path.join(privateRepo, 'packages', 'shared'), path.join(targetDir, 'packages', 'shared'), {
    recurse: true,
  });
  syncPublicEditorialSources(privateRepo, targetDir);

  // 10a-fix. The historical public .gitignore inherited unanchored rules
  // from an old private layout (`session/`, `packages/`) that match ANY
  // directory with that name at any depth. They silently dropped
  // src/session/ and packages/shared from `git add .`, leaving the mirror
  // unable to typecheck — the chronic Public Distribution Smoke failure
  // (TS2307). Anchor session to the root (runtime junk) and drop the
  // packages rule (the shared package is part of the distribution now).
  const gitignorePath = path.join(targetDir, '.gitignore');
  if (fs.existsSync(gitignorePath)) {
    const original = fs.readFileSync(gitignorePath, 'utf-8');
    const fixed = original
      .replace(/^session\/\s*$/m, '/session/')
      .replace(/^packages\/\s*$\n?/m, '');
    if (fixed !== original) {
      fs.writeFileSync(gitignorePath, fixed, 'utf-8');
      console.log('[FIX] Normalized overreaching .gitignore rules (session/, packages/)');
    }
  }

  // Apps are local-first products (ADR-0017): they must never cross the
  // publication boundary. Remove any legacy apps/ tree from the target.
  rmIf(path.join(targetDir, 'apps'), { recurse: true });
  // Exception (ADR-0017.1): Academy Landing is the public marketing URL
  // (gentlevanguard.github.io) — static, self-contained, no secrets. It is
  // the only app that crosses the publication boundary. Deploy workflow:
  // This is a source snapshot in the legacy product distribution, not a second Pages deployment.
  const academyLandingSrc = path.join(privateRepo, 'apps', 'academy-landing');
  const academyLandingDst = path.join(targetDir, 'apps', 'academy-landing');
  if (fs.existsSync(academyLandingSrc)) {
    copyIf(academyLandingSrc, academyLandingDst, { recurse: true });
  }

  const ciScripts = [
    'src/installer-doctor.ts',
    'src/installer-bootstrap.ts',
    'src/core/run-command.ts',
    'src/review/test-runner-optimized.ts',
    'src/mcp/fetch-server-native.ts',
    'src/web/web-crawler.ts',
    'src/npm-ci-check.ts',
    'src/validate-tool-configs.ts',
    'src/integrations/cross-workspace-validator.ts',
    'src/monitor/enforce-error-budget.ts',
    'src/monitor/performance-slo-monitor.ts',
    'src/sdd/check-sdd-gate.ts',
    'src/security/generate-sbom.ts',
    'src/tools/generate-management-report.ts',
    'scripts/validation/validate-complete-system.ts',
    'scripts/validation/full-stack-verification.ts',
    'scripts/validation/final-validation.ts',
    'scripts/validation/validate-token-system.ts',
    'scripts/utilities/ops/receipt-manager.ts',
    'scripts/utilities/ops/staged-review.ts',
  ];
  for (const rel of ciScripts) {
    const src = path.join(privateRepo, rel);
    if (fs.existsSync(src)) {
      const dst = path.join(targetDir, rel);
      mkdirp(path.dirname(dst));
      fs.copyFileSync(src, dst);
    }
  }

  copyIf(
    path.join(privateRepo, 'config', 'installer-manifest.json'),
    path.join(targetDir, 'config', 'installer-manifest.json'),
  );
  // The public tree deliberately excludes opencode.json (private agent
  // runtime config) while the installer product ships it. Patch the manifest
  // COPY so install:doctor --strict validates exactly what the public
  // distribution contains instead of failing on a file that never crosses.
  const publicManifestPath = path.join(targetDir, 'config', 'installer-manifest.json');
  if (fs.existsSync(publicManifestPath)) {
    try {
      const manifest = JSON.parse(fs.readFileSync(publicManifestPath, 'utf-8')) as {
        runtime?: { configuration?: string[] };
      };
      if (Array.isArray(manifest.runtime?.configuration)) {
        manifest.runtime.configuration = manifest.runtime.configuration.filter(
          (file) => file !== 'opencode.json',
        );
        fs.writeFileSync(publicManifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf-8');
      }
    } catch {
      // Manifest copy unreadable — leave as-is; the doctor will surface it.
    }
  }
  for (const runtimeConfig of [
    'config/session-autostart.config.json',
    'config/model-router.json',
  ]) {
    copyIf(path.join(privateRepo, runtimeConfig), path.join(targetDir, runtimeConfig));
  }

  // 10b. CI root files
  for (const f of [
    '.gitleaks.toml',
    'package.json',
    '.prettierrc',
    '.prettierignore',
    'VERSION',
    'INSTALLATION.md',
    'pnpm-lock.yaml',
    'pnpm-workspace.yaml',
    'tsconfig.json',
  ]) {
    copyIf(path.join(privateRepo, f), path.join(targetDir, f));
  }

  renderDistributionGuides(targetDir);

  // Adapters
  if (fs.existsSync(path.join(privateRepo, 'adapters'))) {
    rmIf(path.join(targetDir, 'adapters'), { recurse: true });
    copyIf(path.join(privateRepo, 'adapters'), path.join(targetDir, 'adapters'), { recurse: true });
  }

  const pssaSrc = path.join(privateRepo, 'config', 'PSScriptAnalyzerSettings.psd1');
  if (fs.existsSync(pssaSrc)) {
    copyIf(pssaSrc, path.join(targetDir, 'config', 'PSScriptAnalyzerSettings.psd1'));
  }

  // 10c. CI test files
  for (const td of ['tests/unit', 'tests/smoke']) {
    if (fs.existsSync(path.join(privateRepo, td))) {
      rmIf(path.join(targetDir, td), { recurse: true });
      copyIf(path.join(privateRepo, td), path.join(targetDir, td), { recurse: true });
    }
  }

  // Apply the repository-relative exclusions after copying both source and tests.
  removePrivatePublicSources(targetDir, privateRepo);

  // 10d. Public workflow only. Private CI and release workflows must not run against
  // the public distribution: their assertions include private operational assets.
  //
  // `public-installer-windows.yml` va aca porque CORRE en el repo publico: es
  // el que qualify el instalador en un runner Windows y produce
  // `releases/*-qualification.json`. Si falta en la lista, el sync lo borra
  // del repo publico y se pierde la capacidad de re-calificar un release.
  //
  // DOCTRINA SIN- ACTIONS (owner 2026-11-21): la LANDING no lleva workflows —
  // (a) su repo es de la org y el token OAuth sin scope `workflow` rechaza el
  // push entero por un solo yml; (b) sin billing los Actions de la org tampoco
  // corren, asi que el yml alli es peso muerto. La capacidad de calificacion
  // vive en el repo privado y vuelve a las landing cuando haya scope/billing.
  const workflowSrcDir = path.join(privateRepo, '.github', 'workflows');
  const workflowDstDir = path.join(targetDir, '.github', 'workflows');
  if (opts.landing) {
    rmIf(workflowDstDir, { recurse: true });
  } else {
    syncPublicDependabot(privateRepo, targetDir);
    rmIf(workflowDstDir, { recurse: true });
    mkdirp(workflowDstDir);
    for (const wf of ['public-smoke.yml', 'public-installer-windows.yml']) {
      const src = path.join(workflowSrcDir, wf);
      if (!fs.existsSync(src)) continue;
      let content = fs.readFileSync(src, 'utf-8');
      content = content.replace(/branches:\s*\[\s*develop\s*\]/g, 'branches: [main]');
      content = content.replace(/branches:\s*\[(.*?develop.*?)\]/g, 'branches: [main]');
      fs.writeFileSync(path.join(workflowDstDir, wf), content, 'utf-8');
    }
  }
}

/**
 * Parsea la salida de `gh auth status` y decide si las credenciales pueden
 * pushear cambios de GitHub Actions (scope `workflow`). GH013 rechaza el push
 * completo si falta — y es recurrente con el credential helper de gh/OAuth.
 * `gh auth status` puede imprimir por stderr aun con exit 0: se lee todo.
 */
export function parseWorkflowScope(statusOutput: string): 'granted' | 'missing' | 'unknown' {
  const out = statusOutput.toLowerCase();
  if (!/token scopes|scopes:/i.test(out)) return 'unknown';
  // gh imprime cada scope entre comillas (`'repo', 'workflow'`) desde que
  // soporta dos cuentas en la misma salida: sin las comillas en el borde, el
  // parseo decia 'missing' aunque el scope estuviera concedido y el sync
  // excluia los workflows para siempre.
  return /(^|[\s,'"])workflow([\s,'"]|$)/m.test(out) ? 'granted' : 'missing';
}

function detectWorkflowScope(): 'granted' | 'missing' | 'unknown' {
  try {
    // Sin `GH_TOKEN`/`GITHUB_TOKEN`: `gh` debe describir la sesion del keyring,
    // que es la que el push fija (GH_PUSH_CREDENTIAL_ARGS), no un token del
    // entorno con otros scopes.
    const r = runSync('gh', ['auth', 'status'], { timeout: 15000, env: ENV_WITHOUT_GIT_TOKENS });
    return parseWorkflowScope(`${r.stdout ?? ''}${r.stderr ?? ''}`);
  } catch {
    return 'unknown';
  }
}

/**
 * Un rechazo GH013 es la evidencia definitiva de que la credencial del push no
 * puede tocar `.github/workflows`: `gh` puede reportar scopes de otra cuenta
 * (GH_TOKEN del entorno) o del keyring, mientras git empuja con una tercera
 * (fine-grained / app). Por eso el sync intenta el push y solo degrada cuando
 * GitHub lo rechaza, en vez de confiar en la deteccion previa.
 */
export function isWorkflowScopeRejection(output: string): boolean {
  const out = output.toLowerCase();
  if (!out.includes('workflow')) return false;
  return out.includes('gh013') || out.includes('refusing to allow');
}

/**
 * El push fija la credencial de `gh` (sesion de keyring, con scope `workflow`)
 * por encima de la cadena generica del host, y corre sin `GH_TOKEN`/
 * `GITHUB_TOKEN`: las dos son la causa medida de que git empuje con un token
 * sin scope mientras `gh` reporta otro. Solo aplica al push del mirror.
 */
const GH_PUSH_CREDENTIAL_ARGS = [
  '-c',
  'credential.https://github.com.helper=',
  '-c',
  'credential.https://github.com.helper=!gh auth git-credential',
];
const ENV_WITHOUT_GIT_TOKENS = { GH_TOKEN: undefined, GITHUB_TOKEN: undefined };

interface PushOutcome {
  status: number;
  output: string;
}

function pushBranch(publicRepo: string, remote: string, branch: string): PushOutcome {
  const viaGh = runSync('git', ['push', ...GH_PUSH_CREDENTIAL_ARGS, remote, branch], {
    cwd: publicRepo,
    timeout: 180000,
    env: ENV_WITHOUT_GIT_TOKENS,
  });
  const output = `${viaGh.stdout ?? ''}${viaGh.stderr ?? ''}`;
  if (viaGh.status === 0) return { status: 0, output };
  if (isWorkflowScopeRejection(output)) return { status: viaGh.status ?? 1, output };
  // `gh` sin sesion (o ausente): la cadena de helpers de la maquina sigue
  // siendo valida y es lo que el sync usaba antes de fijar la credencial.
  const plain = runSync('git', ['push', remote, branch], { cwd: publicRepo, timeout: 180000 });
  return { status: plain.status ?? 1, output: `${plain.stdout ?? ''}${plain.stderr ?? ''}` };
}

/**
 * neutralizeWorkflowsWithoutScope — arreglo definitivo del fallo recurrente
 * `refusing to allow an OAuth App to create or update workflow ... without
 * workflow scope`. En vez de fallar el push entero (y dejar el mirror
 * inconsistente): si el scope falta o es indeterminable, se restauran los
 * workflows al estado de origin/<branch> ANTES del commit. El sync publica
 * todo lo demás y reporta el drift pendiente con el comando de arreglo.
 * El cambio de workflows NO se pierde: su fuente es el repo privado y el
 * próximo sync con scope lo publica.
 */
function neutralizeWorkflowsWithoutScope(publicRepo: string, branch: string): void {
  const scope = detectWorkflowScope();
  if (scope === 'granted') return;
  const diff = runSync(
    'git',
    ['diff', '--name-only', `origin/${branch}`, '--', '.github/workflows'],
    { cwd: publicRepo, timeout: 30000 },
  );
  if (!(diff.stdout ?? '').toString().trim()) return;
  runSync('git', ['checkout', `origin/${branch}`, '--', '.github/workflows'], {
    cwd: publicRepo,
    timeout: 30000,
  });
  console.log(
    `[WARN] .github/workflows excluido del sync (credenciales sin scope 'workflow'` +
      `${scope === 'unknown' ? ', indeterminable' : ''}) — el resto publica normal.`,
  );
  console.log('[WARN] Drift de workflows pendiente. Arreglo permanente (interactivo, 1 vez):');
  console.log(
    '         gh auth refresh -s workflow   (o correr con `env -u GH_TOKEN -u GITHUB_TOKEN` si',
  );
  console.log('         el entorno define un token sin scope que tapa la sesion de keyring)');
  console.log('       Luego re-ejecutar el sync: publicará los workflows pendientes.');
}

/**
 * Commit and push to distribution branches (main, develop).
 *
 * Git commands use array form (runSync) — never shell strings — because
 * `cmd /d /s /c` + Node arg quoting strips inner quotes, turning
 * `git commit -m "sync: automated ..."` into pathspec errors (silent no-op).
 * Every command's exit status is validated; failures are loud.
 */
function pushToAllBranches(opts: SyncOptions): string[] {
  const { publicRepo, publicRepoSlug } = opts;
  /** Branches whose publication did NOT land on the remote. */
  const failed: string[] = [];
  // URL de push desde el slug declarado. Acepta "owner/repo" o una URL completa.
  const remoteUrl = publicRepoSlug.includes(':')
    ? publicRepoSlug
    : `https://github.com/${publicRepoSlug}.git`;
  console.log(`[INFO] Destino de push: ${remoteUrl}`);
  const git = (args: string[]): string => {
    const r = runSync('git', args, { cwd: publicRepo, timeout: 180000 });
    if (r.status !== 0) {
      throw new Error(
        `git ${args.join(' ')} → exit ${r.status}: ${(r.stderr || r.stdout).slice(0, 300)}`,
      );
    }
    return r.stdout;
  };

  // Recibo de publicación: lee el árbol REAL de la rama en el remoto y lo
  // compara contra el commit publicado (public-readback.ts). Un push que
  // "sale con exit 0" no basta: acá la rama cuenta como publicada solo si el
  // remoto sirve exactamente ese contenido.
  const certify = (branch: string): void => {
    const readback = readbackPublishedTree({ repoDir: publicRepo, remoteUrl, branch });
    console.log(formatReadback(readback));
    if (!readback.ok) failed.push(branch);
  };

  try {
    git(['fetch', '--all', '--prune']);
  } catch {
    console.log('[WARN] git fetch --all failed — continuing with current refs');
  }

  let remoteBranches: string[] = [];
  try {
    remoteBranches = git(['branch', '-r'])
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => /^origin\/(\S+)/.test(l) && !l.includes('->'))
      .map((l) => l.replace(/^origin\//, ''));
  } catch {
    // no remote refs
  }
  if (remoteBranches.length === 0) remoteBranches = ['main'];
  // Only sync real distribution branches — never dependabot/feature PR branches.
  const SYNC_BRANCHES = new Set(['main', 'develop']);
  const skipped = remoteBranches.filter((b) => !SYNC_BRANCHES.has(b));
  remoteBranches = remoteBranches.filter((b) => SYNC_BRANCHES.has(b));
  if (skipped.length > 0) {
    console.log(`[SKIP] Non-distribution branches excluded from sync: ${skipped.join(', ')}`);
  }
  console.log(`[DETECT] Remote branches: ${remoteBranches.join(', ')}`);

  let priorBranch = 'main';
  try {
    priorBranch = git(['branch', '--show-current']).trim();
  } catch {
    // detached
  }

  // Check all destinations before the first reset or publication.
  if (!opts.landing) {
    for (const branch of remoteBranches) {
      if (git(['ls-tree', '--name-only', 'origin/' + branch, '--', 'public']).trim()) {
        throw Error('Inherited public/ entry on origin/' + branch);
      }
    }
  }
  for (const branch of remoteBranches) {
    console.log(`[BRANCH] Syncing to '${branch}'...`);

    const localBranch = (() => {
      try {
        return git(['branch', '--list', branch]);
      } catch {
        return '';
      }
    })();

    // Un mirror sucio por ruido de fin de linea (CRLF en Windows) bloquea el
    // `checkout` del SIGUIENTE branch: el reset duro viene despues y lo
    // descartaria igual, pero nunca se llega. Descartar antes de cambiar de
    // branch convierte el fallo en un no-evento (no se pierde nada nuevo: el
    // `reset --hard origin/<branch>` de abajo ya descarta todo lo local).
    try {
      git(['reset', '--hard']);
    } catch (err) {
      console.log(`[WARN] Could not reset local changes before checkout: ${String(err)}`);
    }

    try {
      if (localBranch.trim().length === 0) {
        git(['checkout', '-B', branch, `origin/${branch}`]);
      } else {
        git(['checkout', branch]);
      }
    } catch (err) {
      console.log(`[WARN] Could not checkout ${branch}: ${String(err)}`);
      failed.push(branch);
      continue;
    }

    try {
      git(['reset', '--hard', `origin/${branch}`]);
    } catch (err) {
      console.log(`[WARN] Could not reset to origin/${branch} — skipping: ${String(err)}`);
      failed.push(branch);
      continue;
    }

    syncFilesToBranch(opts, publicRepo);
    neutralizeWorkflowsWithoutScope(publicRepo, branch);

    const timestamp = new Date().toISOString().replace('T', ' ').slice(0, 16);
    const commitMsg = `sync: automated sync from private repo - ${timestamp}`;
    const addResult = runSync('git', ['add', '.'], { cwd: publicRepo, timeout: 120000 });
    if (addResult.status !== 0) {
      console.log(`[FAIL] git add . on '${branch}': ${(addResult.stderr || '').slice(0, 300)}`);
      failed.push(branch);
      continue;
    }
    const commitResult = runSync('git', ['commit', '-m', commitMsg], {
      cwd: publicRepo,
      timeout: 60000,
    });
    if (commitResult.status === 0) {
      console.log(`[OK] Committed to '${branch}': ${commitMsg}`);
    } else if (/nothing to commit/i.test(`${commitResult.stdout}${commitResult.stderr}`)) {
      console.log(`i  Nothing to commit on '${branch}' — up to date`);
      // Sin commit nada nuevo sale, pero el destino puede estar atrasado: la
      // rama solo certifica si el remoto YA sirve este contenido.
      certify(branch);
      continue;
    } else {
      console.log(
        `[FAIL] Commit on '${branch}' → exit ${commitResult.status}: ${(commitResult.stderr || commitResult.stdout).slice(0, 300)}`,
      );
      failed.push(branch);
      continue;
    }
    // El destino se resuelve desde `publicRepoSlug` y se PINEA como remote
    // explicito. Antes se hacia `git push origin` a ciegas: el remoto del
    // checkout podia ser el mirror de distribucion mientras el destino
    // declarado era la landing, y el push iba al repo equivocado en silencio
    // (publicRepoSlug se parseaba y nunca se usaba).
    const remote = `public-${branch}`;
    runSync('git', ['remote', 'remove', remote], { cwd: publicRepo, timeout: 30000 });
    const addRemote = runSync('git', ['remote', 'add', remote, remoteUrl], {
      cwd: publicRepo,
      timeout: 30000,
    });
    if (addRemote.status !== 0) {
      console.log(
        `[FAIL] No se pudo fijar el remoto '${remote}' → ${publicRepoSlug}: ${(addRemote.stderr || addRemote.stdout).slice(0, 200)}`,
      );
      failed.push(branch);
      continue;
    }
    const pushResult = pushBranch(publicRepo, remote, branch);
    if (pushResult.status === 0) {
      console.log(`[OK] Pushed to ${publicRepoSlug} (${branch}) via ${remote}`);
      certify(branch);
    } else if (isWorkflowScopeRejection(pushResult.output)) {
      // La credencial que usa git no puede tocar workflows aunque `gh` diga lo
      // contrario (GH_TOKEN del entorno con otros scopes, token fine-grained).
      // El rechazo es la evidencia: se descartan SOLO los workflows bajo
      // .github/workflows, se reescribe el commit del mirror y se reintenta una
      // vez. El resto del contenido publica igual.
      console.log(
        '[WARN] GitHub rechazo el push por el scope `workflow` (GH013): se descartan los workflows y se reintenta.',
      );
      runSync('git', ['checkout', `origin/${branch}`, '--', '.github/workflows'], {
        cwd: publicRepo,
        timeout: 30000,
      });
      runSync('git', ['commit', '--amend', '--no-edit'], { cwd: publicRepo, timeout: 60000 });
      const retry = pushBranch(publicRepo, remote, branch);
      if (retry.status === 0) {
        console.log(`[OK] Pushed to ${publicRepoSlug} (${branch}) sin workflows`);
        certify(branch);
        console.log(
          '[WARN] Drift de workflows pendiente: credencial sin scope `workflow`. ' +
            'Correr con `env -u GH_TOKEN -u GITHUB_TOKEN` o refrescar el scope.',
        );
      } else {
        console.log(
          `[FAIL] Push to ${branch} (retry sin workflows) → exit ${retry.status}: ${retry.output.slice(0, 300)}`,
        );
        failed.push(branch);
      }
    } else {
      console.log(
        `[FAIL] Push to ${branch} → exit ${pushResult.status}: ${pushResult.output.slice(0, 300)}`,
      );
      failed.push(branch);
    }
  }

  try {
    git(['checkout', priorBranch]);
  } catch (err) {
    console.log(`[WARN] Could not restore prior branch '${priorBranch}': ${String(err)}`);
  }

  return failed;
}

function main(): void {
  const opts = parseArgs();
  const { privateRepo, publicRepo } = opts;

  // GUARDIA DE DESTINO
  // La landing y el repo de distribucion son destinos distintos con layouts
  // distintos. Mandar el stack completo a la landing reemplazaria el sitio de
  // marca, y mandar solo la landing al repo de distribucion publicaria un
  // sitio que no se sirve ahi. Este check hace que el error sea imposible en
  // vez de silencioso.
  const isLandingTarget = opts.publicRepoSlug.includes(LANDING_SLUG);
  if (isLandingTarget && !opts.landing) {
    console.error(
      `[ABORT] Destino = ${opts.publicRepoSlug} (landing de marca) sin --landing.\n` +
        '        Ese repo sirve el sitio desde la raiz y solo debe recibir\n' +
        '        web corporativa + /academy/. El sync completo del stack (docs,\n' +
        '        instalador .exe, artifacts) va a:\n' +
        '          EmmanuelOrtiz87/gentle-vanguard-public\n' +
        '        Para publicar la web y Academy, usar: --landing\n' +
        '        Para publicar el stack, quitar --landing o pasar\n' +
        '        --public-repo-slug=EmmanuelOrtiz87/gentle-vanguard-public',
    );
    process.exit(2);
  }
  if (opts.landing && !isLandingTarget) {
    console.error(
      `[ABORT] --landing usado con destino ${opts.publicRepoSlug}.\n` +
        '        --landing solo es valido con ' +
        LANDING_SLUG,
    );
    process.exit(2);
  }

  console.log('=== Syncing Private -> Public Repo ===');
  console.log(`[INFO] privateRepo=${privateRepo}`);
  console.log(`[INFO] publicRepo=${publicRepo}`);
  console.log(
    `[INFO] destino=${opts.publicRepoSlug}${opts.landing ? ' (WEB + ACADEMY)' : ' (stack completo)'}`,
  );
  console.log('');

  if (!fs.existsSync(path.join(privateRepo, 'config', 'orchestrator.json'))) {
    console.log(
      '[WARN] privateRepo does not look like a Gentle-Vanguard root (missing config/orchestrator.json)',
    );
  }

  if (!opts.landing) assertFreshPublicPath(publicRepo);
  if (opts.skipPush) {
    console.log('[INFO] --skip-push enabled — running file sync only (no git ops)');
    mkdirp(publicRepo);
    syncFilesToBranch(opts, publicRepo);
    console.log('');
    console.log('=== Sync Complete (skipPush) ===');
    return;
  }

  if (!fs.existsSync(path.join(publicRepo, '.git'))) {
    console.log(`[FATAL] publicRepo is not a git repo: ${publicRepo}`);
    process.exit(1);
  }

  const failedBranches = pushToAllBranches(opts);
  console.log('');
  if (failedBranches.length) {
    console.error(
      `=== Sync Incomplete === ${failedBranches.length} branch(es) NO publicaron: ${failedBranches.join(', ')}`,
    );
    console.error(
      'El contenido quedo commiteado localmente en el repo publico pero NO esta en el remoto.',
    );
    process.exit(1);
  }
  console.log('=== Sync Complete ===');
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))
) {
  main();
}
