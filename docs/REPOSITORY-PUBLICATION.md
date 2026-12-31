# Repository publication strategy

## Purpose

Gentle-Vanguard uses three publication surfaces with different responsibilities:

| Repository                                | Visibility | Role                                                                    |
| ----------------------------------------- | ---------- | ----------------------------------------------------------------------- |
| `gentle-vanguard`                         | Private    | Development, internal operations, telemetry and unreleased work         |
| `gentle-vanguard-public`                  | Public     | Curated distribution, examples, documentation, installer and releases   |
| `gentlevanguard/gentlevanguard.github.io` | Public     | Brand surface: corporate site, Academy catalog and social landing pages |

The public repository is the product surface for users. The private repository is the engineering
workspace. Keeping both public creates duplicated sources of truth and increases the chance that
operational details are published accidentally.

![Pipeline de publicación y repositorios derivados de GentleVanguard](assets/diagrams/gv-publication-pipeline.png)

## Publication rules

1. Keep the development repository private after confirming that no public workflow depends on its
   visibility.
2. Publish locally from the stack after reviewing and approving each destination. Both GitHub
   workflows (`sync-product-public.yml` and `sync-public.yml`) accept only `workflow_dispatch`.
3. Prefer an allowlist of files over a full repository mirror.
4. Never publish `.runtime/`, `.session/`, `.telemetry/`, local databases, keys, logs, or local
   provider credentials.
5. Review generated artifacts and release notes before every publication.
6. Keep `README-PUBLIC.md` as the source that becomes `README.md` in the public repository.

## Local publication after a private push

The pre-push hook runs `src/ops/route-change.ts` to suggest destinations for the latest commit.
Review the full outgoing range when pushing multiple commits. Neither private branch publishes
automatically. Leave the workflows enabled for manual dispatch. Pausing and immediately restoring
them around a push previously allowed GitHub to schedule three runs.

| Destination         | Review locally                                                                            | Publish after approval                                         |
| ------------------- | ----------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| Product             | Follow the distribution checkout procedure below with `--skip-push` in a disposable clone | `npm run publish:public -- --public-repo <dedicated-checkout>` |
| Website and Academy | `node --import tsx src/ops/sync-landing-gentlevanguard.ts --dry-run`                      | `node --import tsx src/ops/sync-landing-gentlevanguard.ts`     |

Use a clean checkout of the approved private commit. The product command updates its target
checkout. Keep unrelated work out of it. Verify the remote commit after publication and check the
live site separately. Local Git pushes do not require GitHub Actions minutes.

## Rehearsing exact recovery offline

Use a dedicated local vault outside both exports. Protect the vault as private data. Keep the
receipt ID separately so a later restore can check the receipt and every object against it. Use
clean private Git checkouts with the canonical origin or a local clone of this workspace. Pass full
commit IDs. The supported targets are `EmmanuelOrtiz87/gentle-vanguard-public` and
`gentlevanguard/gentlevanguard.github.io`. Run this sequence separately for each target.

```powershell
node --import tsx src/release/distribution-recovery.ts capture $vault $target $priorExport $priorSha $priorSource
node --import tsx src/release/distribution-recovery.ts rehearse $vault $target $firstExport $sha $source $secondExport $priorId $newDirectory
node --import tsx src/release/distribution-recovery.ts restore $vault $target $anotherNewDirectory $priorId
```

Set `$priorId` to the first command's returned `id`. Generate the two exports independently from the
same inputs. Use the public exporter with `--skip-push` into empty directories for the product. For
the website, use the static site builder and run the existing web QA gate on the candidate. Keep the
installer and its sidecar fixed across product runs. Verify that both the source commit and any
extra build inputs belong to the intended release before distribution.

The rehearsal verifies matching receipt IDs and creates `current` and `previous` under a new
directory. A restore writes only to a new directory. Trust the result only after exit code 0.
Receipts bind the declared source SHA, target, version, staged Git tree and raw SHA-256 hashes. They
verify files and paths. They do not attest how a supplied export was built, preserve ACLs or grant
publication approval. The CLI never updates a live checkout or contacts a remote.

## Before changing GitHub visibility

Run a secret and history review, confirm branch protection and verify that `PAT_SYNC` is configured
as a GitHub Actions secret. Visibility changes are repository administration actions and should be
performed in GitHub after the working tree changes have been reviewed.

## Current sync boundary

The workflow publishes `build/`, example configuration, selected `docs/`, demos, skills index,
license, changelog, bootstrap/setup files and `README-PUBLIC.md`. The sync script is the source of
truth for the exact allowlist; update it when adding a new public component.

The portal mail checks, product suites, sibling repository hooks and app mirrors depend on private
applications or owner-specific repositories. The exporter and the installer exclude their modules,
tests and npm commands. Keep the reviewed monitor catalog in `config/upstream-watch.public.json`.
Distribution copies it to `config/upstream-watch.json`. Review the URLs, names and instructions
before changing that catalog. Private file paths and internal notes stay in the local configuration.

The source snapshot includes `packages/shared` and exactly four editorial dependencies under
`packages/gv-shorts-core/src`: `providers/whisper-api.ts`, `providers/subtitles.ts`, `types.ts`, and
`types/whisper-node.d.ts`. The owner approved this source closure on 2026-11-24 so that
`src/orchestration/editorial-audio.ts` compiles in the distribution. No other part of that package,
its manifest, or native transcription binary is exported. The exporter rejects missing canonical
inputs; the public TypeScript check verifies the complete exported source tree.

The private `main` branch is authoritative for the public product. Its manual workflow exports the
curated tree, installs the public lockfile without changes, runs TypeScript and the strict installer
doctor, and pushes public `main` only if all checks pass. `PAT_SYNC` must grant access to both
repositories and permission to update workflows. Missing credentials or failed checks stop
publication. GitHub Actions billing must also permit jobs to start.

Dependabot version proposals run monthly in the private repository. The exporter preserves its
ecosystems and options but sets `open-pull-requests-limit: 0` in the public copy. This pauses public
version proposals only; security updates use a separate limit and remain enabled, along with alerts.
Review updates in the private source first and export their validated result; do not merge public
lockfile changes that remove private workspace entries. Homologation preserves this policy.

## Manual sync when GitHub Actions is blocked (billing)

GitHub refuses to start workflow jobs when the account has failed payments or a spending limit that
blocks Actions. No workflow change can compensate: the job never runs.

```
The job was not started because recent account payments have failed or your spending limit
needs to be increased.
```

`gh run view <run-id>` shows that annotation with `steps: []`. Until GitHub Billing is regularized,
the landing can still be synchronized from the local machine by reproducing exactly what the
workflow does.

1. Shallow-clone the target (default branch `main` for the brand repo):

```powershell
$dir = ".runtime\publishing\landing-manual-$([DateTimeOffset]::UtcNow.ToUnixTimeSeconds())"
New-Item -ItemType Directory -Path $dir -Force | Out-Null
Set-Location $dir
git init -q
git remote add origin https://github.com/gentlevanguard/gentlevanguard.github.io.git
git fetch origin main --depth=1
git checkout -q -B main FETCH_HEAD
Set-Location ../..
```

2. Run the same command the workflow uses (`--landing` is required for the brand repo). The script
   runs the publication gates itself (unit tests, assets allowlist, navigation, catalog, chrome,
   identity conformance, snapshots) and prints `APPROVED_ARTIFACT=<path>`:

```powershell
node --import tsx src/infrastructure/sync-to-public.ts `
  --private-repo "$PWD" --public-repo "$PWD\$dir" `
  --public-repo-slug gentlevanguard/gentlevanguard.github.io --skip-push --landing
```

3. Review the diff **before** pushing. Only allowlisted public files may change; no `apps/` outside
   `apps/academy-landing/`, no `.env`, no `node_modules`. CRLF/LF noise appears as worktree-modified
   entries but disappears after `git add -A`; the real content diff is what `git diff --cached`
   reports.

4. Commit and push with the workflow's message shape:

```powershell
git -C $dir add -A
git -C $dir -c user.name="gentle-vanguard-bot" -c user.email="bot@gentle-vanguard" `
  commit -m "sync: automated sync from private repo - <YYYY-MM-DD> (manual run; CI Actions blocked by billing)"
git -C $dir push origin main
```

5. Smoke test the hosted page: expect HTTP 200 and the `GentleVanguard` marker at
   `https://gentlevanguard.github.io/`. Pages usually serves the new build within a minute.

Verified 2026-10-28: the sync was a no-op except `academy/catalog.json`'s `generated` timestamp —
the expected result when the site content was already current and only the scheduled sync was
behind.

## Qué credencial puede publicar workflows

Los dos workflows de la distribución (`public-smoke.yml`, `public-installer-windows.yml`) sólo se
publican si la credencial **que usa git en el push** puede tocar `.github/workflows`.
`gh auth status` es orientativo y puede leer otra cuenta: `GH_TOKEN`/`GITHUB_TOKEN` del entorno
tapan la sesión de keyring, y el credential helper del host (`manager`) puede tener un token sin
`workflow`.

El push del mirror ya no depende de eso: fija la helper de `gh`
(`credential.https://github.com.helper=!gh auth git-credential`, que usa la sesión de keyring) y
corre sin `GH_TOKEN`/`GITHUB_TOKEN`; si `gh` no tiene sesión, vuelve a la cadena de helpers del
host. Publicar no requiere preparar el entorno.

Si el push igual recibe `GH013` (refusing to allow … workflow), el sync se queda con la evidencia:
descarta sólo `.github/workflows`, reescribe el commit del mirror y reintenta una vez; el resto se
publica y el drift queda reportado con el comando de arreglo (`gh auth refresh -s workflow`).

## Release and Installer Distribution

For a manual release, run `npm run release:manual -- vX.Y.Z --dry-run` first. This checks the local
RDD receipt and previews notes without compiling or publishing. When the manual release builds NSIS,
it materializes the approved tag's installer inputs under a fresh `.runtime/nsis-*` directory,
verifies Git blobs and local Git LFS objects, then checks the generated file and its checksum.
Missing LFS objects or a failed attempted build stop this path. The local Node dependencies and NSIS
toolchain remain external inputs. Review signing and distribution policy independently. The
standalone build below uses the current workspace.

When a new version is released:

1. **Verify version alignment**: `npx tsx src/tools/version-sync.ts` verifies that `package.json`,
   `VERSION`, `apps/web-dashboard/package.json`, `CHANGELOG.md`, and `releases/latest-version.json`
   match.
2. **Build Windows Installer**:
   ```powershell
   npm run gv:installer
   ```
   Compiles NSIS executable `dist/Gentle-Vanguard-Setup-<version>.exe` and produces its checksum
   `dist/Gentle-Vanguard-Setup-<version>.exe.sha256`.
3. **Update Manifest**: Ensure `releases/latest-version.json` reflects the new version, SHA256 hash,
   and download URL
   (`https://github.com/EmmanuelOrtiz87/gentle-vanguard-public/releases/download/v<version>/Gentle-Vanguard-Setup-<version>.exe`).
4. **Verify Distribution Integrity**:
   ```powershell
   npx tsx src/release/verify-distribution.ts --offline
   ```
5. **Synchronize Public Repository**:
   ```powershell
   npx tsx src/infrastructure/sync-to-public.ts
   ```
   Syncs code, documentation, workflows, and configuration allowlist to
   `EmmanuelOrtiz87/gentle-vanguard-public` (`main` and `develop` branches).
6. **Publish GitHub Release on Public Repository**: Upload the compiled installer `.exe` and
   `.sha256` checksum as release assets:
   ```powershell
   gh release create v<version> dist/Gentle-Vanguard-Setup-<version>.exe dist/Gentle-Vanguard-Setup-<version>.exe.sha256 --repo EmmanuelOrtiz87/gentle-vanguard-public --title "Gentle-Vanguard v<version>" --notes-file CHANGELOG.md
   ```
7. **Synchronize Brand Landing (if corporate site/Academy was modified)**:
   ```powershell
   npx tsx src/infrastructure/sync-to-public.ts --landing --public-repo-slug gentlevanguard/gentlevanguard.github.io
   ```

## Comprobar el instalador descargado antes de promover una pre-release

Para un instalador de Windows sin cambios desde la compilación calificada, ejecutar
`node --import tsx src/ops/verify-windows-evidence.ts <directorio>`. La herramienta solo lee
archivos. Preparar el directorio con los siguientes insumos.

- `latest-version.proposed.json` contiene el manifiesto propuesto para la nueva versión.
- `assets/` contiene el EXE y su archivo SHA-256 con el nombre del instalador.
- `evidence/release.json` contiene la respuesta de la API de GitHub para la etiqueta pública.
- `evidence/source-qualification.json` proviene del trabajo de compilación cuyo EXE se subió.
- `evidence/download-qualification.json` es el informe del trabajo de descarga ejecutado con
  `release_tag` explícito después de publicar la pre-release.

Verificar en GitHub el origen de los informes, la etiqueta, el commit y el resultado de las
ejecuciones. Los archivos locales no prueban su procedencia. El comparador exige dos entornos
distintos, las trece comprobaciones de conservación de datos e instalación y la coincidencia de
ambos archivos con GitHub. Si se firma el instalador, cambia su hash. Repetir la calificación sobre
el binario firmado antes de comparar la descarga con ese resultado.

## Release checklist

- [ ] No secrets in the working tree or recent commits.
- [ ] Public README explains purpose, installation and limitations.
- [ ] Technical documentation links resolve.
- [ ] `npm run typecheck`, `npm run lint` and relevant tests pass.
- [ ] Public sync is dry-run reviewed.
- [ ] GitHub release created on `EmmanuelOrtiz87/gentle-vanguard-public` with `.exe` asset.

## Pushing when the OAuth token lacks the `workflow` scope

GitHub refuses any push that creates or updates a file under `.github/workflows/` when the
credential is an OAuth token without the `workflow` scope:

```
! [remote rejected] main -> main (refusing to allow an OAuth App to create or update
  workflow .github/workflows/ci.yml without workflow scope)
```

This affects the private repository, the public distribution repository and the landing repository
alike. It is a credential problem, not a code problem.

### The rule that unlocks it

GitHub evaluates the scope against the **tree of the ref update**, not against each commit in the
push. If the workflow file in the pushed tree is byte-identical to the one already on the target
branch, the push is accepted even if an intermediate commit touched it.

That gives two workable options:

1. **Move the check into the delivery gate (preferred).** `production-gate` in CI runs
   `pnpm delivery:gate:pr`, which executes the `pre-pr` stage of `src/delivery/gate.ts`. Any check
   that belongs to CI can live there instead of in the workflow file, and the workflow file stays
   untouched. Coverage is preserved and no credential change is required.
2. **Grant the scope (required for real workflow changes).** Only the owner can do this:

   ```powershell
   $env:GH_TOKEN=''; $env:GITHUB_TOKEN=''
   gh auth refresh -h github.com -s workflow
   ```

   The environment variables must be unset in that process, otherwise `gh` refreshes the ambient
   token instead of the keyring credential that Git Credential Manager uses for `git push`. The
   one-time device code expires, so run it immediately before the push that needs it.

### Surface-specific facts

| Surface                     | Has `.github/workflows/` | Consequence                                           |
| --------------------------- | ------------------------ | ----------------------------------------------------- |
| `gentle-vanguard` (private) | Yes (21 files)           | Any workflow change needs the scope or option 1       |
| `gentle-vanguard-public`    | Yes (2 files)            | Same; the two files only differ by action SHA-pinning |
| `gentlevanguard.github.io`  | No                       | Landing pushes never hit the scope check              |

### Operating notes

- The sync is driven by `src/infrastructure/sync-to-public.ts`. The public distribution repository
  publishes `src/`, `packages/shared`, and the approved four-file editorial closure above on purpose
  ("public distribution is executable source"), plus `pnpm-lock.yaml` and `pnpm-workspace.yaml`, so
  dependency overrides stay consistent between the private and the public lockfiles.
- The sync refuses to run without a current installer: build it with `npm run gv:installer` (NSIS at
  `C:\Program Files (x86)\NSIS\makensis.exe`) and place both the `.exe` and its `.sha256` in the
  `dist/` of the sync worktree.
- Use a detached worktree of `main` as the sync source, never a feature branch:
  `git worktree add .tmp/sync-main main --detach`, then create `.tmp/sync-main/dist/` before
  syncing.
- The pre-push gate has a **tree fence**: it compares `git status --porcelain` before and after the
  checks and fails if the working tree mutates during that window. Do not push while another agent
  or process is editing the repository.

### The sync source must be the worktree, and the verification must use the same source

Two rules that look like details and are not:

1. **The sync copies what it finds on disk, not what `main` contains.** Running it from the normal
   checkout publishes everything that is on disk, including untracked files. Verified 2026-11-23: a
   sync from the working tree carried **1 228 local artifacts** into the public distribution
   repository (campaign previews, rendered PNGs, a `.zip` of a local run) that are not part of
   `main`. The detached worktree of `main` contains only tracked content, so the compliant sync
   removes them again.
2. **Verifying with the same source you synced from is circular.** Re-running the sync from the same
   working tree and getting "0 changes" only proves the repository matches _that_ working tree; it
   says nothing about `main`. The check that means something is: re-sync from the **detached
   worktree of `main`** and require 0 changes.
3. **Worktree and clone must be byte-identical.** `core.autocrlf=true` on Windows converts the text
   files that `.gitattributes` does not cover, and the diff then mixes content changes with
   end-of-line changes. Create both with `core.autocrlf=false` and `core.eol=lf`, and keep
   `.gitattributes` covering every text extension the repo publishes (`*.txt`, `*.csv`, `*.go`,
   `*.mod`, `*.psd1` were missing and caused exactly that noise on 2026-11-23).

   The distribution sync generates its public `.gitattributes` from the private canon, retaining EOL
   and binary rules while removing `filter=lfs`, `diff=lfs` and `merge=lfs`. Public clones therefore
   normalize the same text extensions without requiring private LFS objects. The brand-site export
   keeps its separate boundary.

### Manual sync of the distribution repository (Actions blocked by billing)

Same procedure as the landing, with the distribution target and no `--landing`:

```powershell
$root = $PWD
git -c core.autocrlf=false -c core.eol=lf worktree add "$root\.tmp\sync-main" main --detach
New-Item -ItemType Directory -Force -Path "$root\.tmp\sync-main\dist"
Copy-Item "$root\dist\Gentle-Vanguard-Setup-<version>.exe" "$root\.tmp\sync-main\dist\"
Copy-Item "$root\dist\Gentle-Vanguard-Setup-<version>.exe.sha256" "$root\.tmp\sync-main\dist\"
git -c core.autocrlf=false -c core.eol=lf clone --depth 1 --branch main `
  --single-branch https://github.com/EmmanuelOrtiz87/gentle-vanguard-public.git $dir
node --import tsx src/infrastructure/sync-to-public.ts `
  --private-repo "$root\.tmp\sync-main" --public-repo "$dir" `
  --public-repo-slug EmmanuelOrtiz87/gentle-vanguard-public --skip-push
git -C $dir status --porcelain   # <- el diff real, ya sin ruido de fin de linea
git -C $dir -c user.name="gentle-vanguard-bot" -c user.email="bot@gentle-vanguard" `
  commit -m "sync: automated sync from private repo - <YYYY-MM-DD> (manual run; CI Actions blocked by billing)"
git -C $dir push origin main
npm run publish:readback -- --repo "$dir" --branch main --remote-url origin
```

### Readback: a push exiting 0 is not evidence of publication

The sync runs the QA gate **before** the push and, since 2026-11-30, a **readback** **after** it
(`src/infrastructure/public-readback.ts`, wired into `pushToAllBranches`). The readback asks the
remote which commit it serves right now (`git ls-remote`, not the cached local ref), and when that
commit differs it fetches the served tree and compares it file by file against the published commit.
The verdict is a `[READBACK] rama '<b>': OK` line carrying the file count, the commit and a sha256
**fingerprint** over the sorted `path\0blob` pairs of the certified tree. Any missing, extra or
changed file marks the branch as NOT published (the sync exits non-zero), listing up to ten paths
with both blob hashes.

- On demand, for any checkout/branch:
  `npm run publish:readback -- --repo <checkout> --branch main --remote-url origin` (`--json` for
  machine-readable output).
- Blob shas are content hashes, so the comparison is byte-exact without reading every file; for
  drift the fingerprint describes what the remote **serves today**, not what was intended.
- This also covers the "Nothing to commit — up to date" path: the branch only certifies if the
  destination remote already serves that content, closing the silent gap where a different
  destination lagged and nobody noticed.

## Distribución de apps nativas

El stack conserva la fuente de **GV Music**, **GV Agenda**, **GV Deck**, **GV Voice Studio** y **GV
Connect**. Cada producto tiene un repositorio hermano con historial independiente. Kairós y los
proyectos de clientes se mantienen en Sandbox. Nunca agregues el stack como remoto a los repos que
compartís.

La distribución privada exige confirmar la visibilidad del destino. Consultá el repositorio
correspondiente con
`gh repo view EmmanuelOrtiz87/GV-Music --json nameWithOwner,visibility,isArchived` (reemplazá el
nombre según el producto). Si figura como público, detené el envío privado y revisá el canal de
distribución con el titular. Reintentar la sincronización no corrige la visibilidad.

### GV Agenda pública

Desde el 29 de diciembre de 2026 el titular conserva únicamente el canal público
`EmmanuelOrtiz87/GV-Agenda` (ID 1502691582). Ejecutá `npm run apps:sync -- --check-agenda` con la
copia hermana limpia. Este modo comprueba exclusivamente Agenda, incluso con la sincronización
pausada. Exige identidad, visibilidad pública, repositorio activo original, rama predeterminada
main, ambas URL y las ramas main y develop alineadas con la copia local. Calcula la exportación en
una copia temporal y compara el árbol completo. Una diferencia exige revisión y un PR público
autorizado. No se publica ni importa automáticamente. El hook del stack solo avanza su referencia
interna si la comparación pasa. `--apply` requiere seleccionar destinos privados y rechaza Agenda
incluso en una lista mixta.

### Procedimiento de distribución

1. Antes de editar, traé los cambios de cada repo privado con avance rápido. Si alguien modificó una
   copia, incorporá los cambios a la fuente nativa y revisá las diferencias antes de continuar.
2. Para **Music, Agenda, Deck y Voice Studio**, prepará los cambios nativos en Git y ejecutá
   `npm run apps:private` para comparar el índice contra las copias hermanas (o filtrá una sola app,
   por ejemplo `npm run apps:private -- gv-voice-studio`).
3. Solo para Music y Voice Studio, revisá el diff y ejecutá `npm run apps:private -- --apply <app>`
   para crear el commit local de la app. Se rechazan bajas, ramas inesperadas y cambios
   independientes. Tras clonar, ejecutá el mismo comando con las fuentes iguales para registrar la
   primera referencia local.
4. Para **GV Connect**, la entrega autónoma y el árbol del repositorio hermano `GV-Connect` se
   generan desde `apps/vanguard-connect/scripts/package-installer.ts --repository` (allowlist sin
   `.env`, perfiles ni laboratorio) y se validan con `npm test` (`scripts/standalone.test.mjs`)
   dentro del paquete exportado.
5. Comprobá las pruebas independientes antes de publicar: `npm ci` y `npm run release:check` en
   Music; `npm ci`, Chromium de Playwright y `npm test` en Agenda; `npm ci`, `npm run typecheck`,
   `npm test` y `npm run build` en Voice Studio; `npm test` en Connect; y `personal/HOST.md` en Deck
   (`format-baseline.json` conserva los bytes base de los archivos intactos).
6. Repetí la comparación. Revisá los cambios salientes y la visibilidad privada del destino antes
   del push manual a cada repo privado. Agenda y Deck se verifican como canales públicos. El comando
   no publica ni concede permisos. Compartí únicamente el proyecto que corresponda, sin credenciales
   ni perfiles.

### Sincronización automática de las apps privadas

En la copia principal del titular, los hooks post-commit y post-merge de Lefthook ejecutan
`src/ops/private-apps-sync.ts` al confirmar en `main` o `develop` para Music y Voice Studio. Agenda
y Deck solo se comparan con sus repositorios públicos. El origen es el stack privado y el punto de
control de cada aplicación vive en `refs/gv-sync/gv-*`. Las copias independientes deben estar
limpias en `main`, con `develop` integrada. Para Music y Voice Studio, el flujo revisa la identidad
privada en GitHub, los destinos de lectura y escritura, los cambios independientes y las posibles
credenciales, y publica `main` y `develop` de cada app en una operación Git atómica, sin forzar. GV
Connect usa su propio empaquetador por versión (`package-installer.ts`), mientras Kairós y los
proyectos de clientes quedan aparte en Sandbox.

Si aparece «Pendiente», el commit del stack se conserva. Revisá las diferencias con
`npm run apps:private`, conciliá los cambios del repo hermano y usá `npm run apps:sync`. La
siguiente confirmación también reintenta los cambios pendientes. Para pausar, ejecutá
`git config --local gv.autosync false`. Para reanudar, usá `git config --local gv.autosync true`. En
un clon nuevo, verificá primero los árboles y fijá cada referencia de control al commit comprobado.
El flujo manual anterior sigue disponible con los hooks en pausa.
