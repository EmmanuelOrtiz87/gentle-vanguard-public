#!/usr/bin/env node

/**
 * create-installer.ts — Builds the Gentle-Vanguard Windows installer (NSIS).
 *
 * Design (aligned with config/installer-manifest.json installerPolicy):
 *   - mode: bootstrapper — the installer ships the executable distribution and
 *     delegates dependency installation + verification to install:bootstrap.
 *   - neverBundlesSecrets: no keys, no encrypted payloads, no master.key.
 *   - Version is read from package.json (single source of truth).
 *
 * Usage:
 *   npm run gv:installer
 *   npm run gv:installer -- --dry-run
 */

import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { runSync } from '../core/run-command.js';
import { readJsonOrThrow } from '../core/json-io.js';
import { inventory } from '../installer/remove-dependencies.js';
import { renderPrivacyNotice } from '../installer/privacy-notice.js';
import { stagePayload } from '../installer/payload.js';
import { finalizeInstaller } from '../installer/finalize.js';
import { findMakensis } from '../installer/nsis.js';

const ROOT = resolve(process.cwd());
const args = process.argv.slice(2);
const outputIndex = args.indexOf('--isolated');
const dest = args[outputIndex + 1];
if (outputIndex >= 0 && (!dest || dest.startsWith('-')))
  throw Error('Expected --isolated <new directory>');
const output = outputIndex < 0 ? ROOT : resolve(dest);
if (outputIndex >= 0 && !output.startsWith(join(ROOT, '.runtime') + sep)) {
  throw Error('Use a new directory under .runtime for --isolated');
}
if (outputIndex >= 0) mkdirSync(output);
const BUILD_DIR = join(output, 'build');
const STAGE_DIR = join(BUILD_DIR, 'installer-payload');
const DIST_DIR = join(output, 'dist');
const dryRun = args.includes('--dry-run') || args.includes('-DryRun');
if (args.includes('--skip-encrypt') || args.includes('-SkipEncrypt')) {
  console.log('[WARN] --skip-encrypt is deprecated: the bootstrapper installer never encrypts.');
}

function step(msg: string): void {
  console.log(`[BUILD] ${msg}`);
}
function ok(msg: string): void {
  console.log(`  [OK] ${msg}`);
}

interface SignOutcome {
  status: 'signed' | 'skipped' | 'failed';
  detail: string;
}

/**
 * Optional Authenticode signing. Runs only when explicitly configured:
 *   GV_SIGNTOOL_PATH      — full path to signtool.exe (or on PATH)
 *   GV_SIGNING_CERT       — path to .pfx certificate
 *   GV_SIGNING_CERT_PASSWORD — certificate password (optional if prompt-free pfx)
 * Unsigned installers trigger SmartScreen; the skip is reported honestly.
 */
function trySignInstaller(installerPath: string): SignOutcome {
  const cert = process.env.GV_SIGNING_CERT;
  const certPassword = process.env.GV_SIGNING_CERT_PASSWORD;
  const signtool =
    process.env.GV_SIGNTOOL_PATH ??
    ['signtool.exe', 'C:\\Program Files (x86)\\Windows Kits\\10\\bin\\x64\\signtool.exe'].find(
      (p) => {
        try {
          return runSync(p, ['/?'], { timeout: 10000 }).status === 0;
        } catch {
          return false;
        }
      },
    );

  if (!cert || !signtool) {
    return {
      status: 'skipped',
      detail:
        'no signing configured (set GV_SIGNTOOL_PATH + GV_SIGNING_CERT to sign). Installer will show SmartScreen warning.',
    };
  }

  const signArgs = [
    'sign',
    '/f',
    cert,
    ...(certPassword ? ['/p', certPassword] : []),
    '/tr',
    process.env.GV_TIMESTAMP_URL ?? 'http://timestamp.digicert.com',
    '/td',
    'sha256',
    '/fd',
    'sha256',
    installerPath,
  ];
  try {
    const result = runSync(signtool, signArgs, { timeout: 120000 });
    if (result.status === 0) return { status: 'signed', detail: `signed with ${cert}` };
    return { status: 'failed', detail: `signtool exit code ${result.status}` };
  } catch (err) {
    return { status: 'failed', detail: err instanceof Error ? err.message : String(err) };
  }
}

/** Both launchers must work without a pre-existing tsx installation. */
function setupCmd(repair: boolean): string {
  return [
    '@echo off',
    'setlocal',
    'cd /d "%~dp0" || exit /b 1',
    repair ? 'echo Gentle-Vanguard Repair' : 'echo Gentle-Vanguard Bootstrap',
    'where node >nul 2>nul || (echo [X] Install Node.js 22.18+ & goto failed)',
    'where pnpm >nul 2>nul || (echo [X] Install pnpm 11+ & goto failed)',
    'where git >nul 2>nul || (echo [X] Install Git & goto failed)',
    'echo Installing locked dependencies and checking the local runtime...',
    'call pnpm install --frozen-lockfile || goto failed',
    'node --import tsx src/infrastructure/installer-bootstrap.ts --distribution || goto failed',
    repair ? 'echo Repair finished.' : 'echo Bootstrap finished.',
    'if /i not "%~1"=="--noninteractive" pause',
    'exit /b 0',
    ':failed',
    'echo [X] Setup failed. Review the error above.',
    'if /i not "%~1"=="--noninteractive" pause',
    'exit /b 1',
  ].join('\r\n');
}

interface NsiOptions {
  version: string;
  stageDir: string;
  nsiPath: string;
}

function generateNsi({ version, stageDir, nsiPath }: NsiOptions): void {
  const notice = join(BUILD_DIR, 'installer-privacy.txt');
  const policy = readFileSync(join(stageDir, 'docs', 'guides', 'installer-privacy.md'), 'utf8');
  if (!policy.trim()) throw new Error('Missing installer privacy notice');
  // NSIS reads Unicode page text with a UTF-16LE BOM.
  writeFileSync(notice, '\uFEFF' + renderPrivacyNotice(policy), 'utf16le');
  const manifest = join(BUILD_DIR, 'inventory.json');
  writeFileSync(manifest, JSON.stringify(inventory(stageDir)));
  const product = 'Gentle-Vanguard';
  const nsi = `; ${product} Installer v${version} - bootstrapper edition
; AUTO-GENERATED by src/cli/create-installer.ts - do not edit manually.
; Policy: config/installer-manifest.json (neverBundlesSecrets, requiresConsentForExternalDownloads)

!define PRODUCT_NAME "${product}"
!define PRODUCT_VERSION "${version}"
!define PRODUCT_PUBLISHER "${product}"
!define UNINST_KEY "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\${product}"

SetCompressor lzma
RequestExecutionLevel user
Unicode true

VIProductVersion "${version}.0"
VIFileVersion "${version}.0"
VIAddVersionKey /LANG=1033 "ProductName" "${product}"
VIAddVersionKey /LANG=1033 "CompanyName" "${product}"
VIAddVersionKey /LANG=1033 "ProductVersion" "${version}"
VIAddVersionKey /LANG=1033 "FileVersion" "${version}"
VIAddVersionKey /LANG=1033 "FileDescription" "${product} Setup"
VIAddVersionKey /LANG=1033 "OriginalFilename" "${product}-Setup-${version}.exe"
VIAddVersionKey /LANG=1033 "LegalCopyright" "Copyright (c) Gentle-Vanguard contributors"

Name "\${PRODUCT_NAME} \${PRODUCT_VERSION}"
OutFile "${join(DIST_DIR, `${product}-Setup-${version}.exe`)}"
InstallDir "$LOCALAPPDATA\\Programs\\\${PRODUCT_NAME}"

!include "MUI2.nsh"
!include "LogicLib.nsh"
; nsExec plugin is called directly (no header shipped with NSIS 3)

!define MUI_FINISHPAGE_RUN "$INSTDIR\\bootstrap.cmd"
!define MUI_FINISHPAGE_RUN_NOTCHECKED
!define MUI_FINISHPAGE_RUN_TEXT "Descargar paquetes con pnpm y crear la base local de Nexus"

!define MUI_WELCOMEPAGE_TITLE "Instalar Gentle-Vanguard"
!insertmacro MUI_PAGE_WELCOME
!define MUI_PAGE_HEADER_TEXT "Privacidad y cambios en el equipo"
!define MUI_PAGE_HEADER_SUBTEXT "Revisá el aviso antes de elegir la carpeta de instalación."
!define MUI_LICENSEPAGE_TEXT_TOP "El programa crea accesos en Inicio y registra la instalación para tu cuenta."
!define MUI_LICENSEPAGE_TEXT_BOTTOM "La descarga de paquetes es opcional. Para desinstalar necesitás Node.js 22.18 o posterior."
!define MUI_LICENSEPAGE_BUTTON "Siguiente >"
!insertmacro MUI_PAGE_LICENSE "${notice}"
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!define MUI_FINISHPAGE_TITLE "Instalación completada"
!define MUI_PAGE_CUSTOMFUNCTION_PRE CheckPrerequisites
!insertmacro MUI_PAGE_FINISH

!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES

!insertmacro MUI_LANGUAGE "Spanish"

Function CheckPrerequisites
  nsExec::ExecToStack 'cmd /c node --version'
  Pop $0
  \${If} $0 != 0
    MessageBox MB_YESNO|MB_ICONQUESTION "No se detectó Node.js en el equipo.$\\n$\\nGentle-Vanguard requiere Node.js 22.18+ y pnpm 11+.$\\n¿Querés abrir https://nodejs.org para descargar Node.js?" IDYES openNode IDNO continueInstall
    openNode:
      ExecShell "open" "https://nodejs.org"
      MessageBox MB_OK|MB_ICONINFORMATION "Después de instalar Node.js, ejecutá$\\n  npm install -g pnpm@11$\\ny después ejecutá $INSTDIR\\bootstrap.cmd"
      Abort
    continueInstall:
      DetailPrint "La instalación continúa sin Node.js. Seguí las instrucciones de bootstrap.cmd."
  \${EndIf}
FunctionEnd

!include "FileFunc.nsh"
; Check both silent and interactive destinations before any payload is written.
Function RequireEmpty
  Pop $0
  StrCpy $1 $0
  ancestor:
    System::Call 'kernel32::GetFileAttributesW(w r1) i.r2'
    IntCmp $2 -1 parent
    IntOp $3 $2 & 0x410
    IntCmp $3 16 parent unsafe unsafe
  parent:
    \${GetParent} "$1" $2
    StrCmp $2 "" contents
    StrCmp $2 $1 contents
    StrCpy $1 $2
    Goto ancestor
  contents:
    ClearErrors
    CreateDirectory "$0"
    IfErrors unsafe
    ClearErrors
    FindFirst $1 $2 "$0\\*"
    IfErrors unsafe
  entry:
    StrCmp $2 "" empty
    StrCmp $2 "." next
    StrCmp $2 ".." next
    FindClose $1
    Goto unsafe
  next:
    FindNext $1 $2
    Goto entry
  empty:
    FindClose $1
    Return
  unsafe:
    MessageBox MB_OK|MB_ICONSTOP "Elegí una carpeta nueva o vacía sin enlaces. Revisá también la carpeta de Gentle-Vanguard en Inicio." /SD IDOK
    SetErrorLevel 2
    Abort
FunctionEnd

Section "Core" SecCore
  SectionIn RO
  ReadRegStr $0 HKCU "\${UNINST_KEY}" "InstallLocation"
  StrCmp $0 "" fresh
  MessageBox MB_OK|MB_ICONSTOP "Ya existe una instalación. Guardá una copia de tus datos antes de desinstalar." /SD IDOK
  SetErrorLevel 2
  Abort
  fresh:
  Push "$INSTDIR"
  Call RequireEmpty
  Push "$SMPROGRAMS\\\${PRODUCT_NAME}"
  Call RequireEmpty
  SetOverwrite off
  SetOutPath "$INSTDIR"
  File /r "${stageDir}\\*.*"

  ; Add/Remove Programs entry
  WriteRegStr HKCU "\${UNINST_KEY}" "DisplayName" "\${PRODUCT_NAME} \${PRODUCT_VERSION}"
  WriteRegStr HKCU "\${UNINST_KEY}" "DisplayVersion" "\${PRODUCT_VERSION}"
  WriteRegStr HKCU "\${UNINST_KEY}" "Publisher" "\${PRODUCT_PUBLISHER}"
  WriteRegStr HKCU "\${UNINST_KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "\${UNINST_KEY}" "UninstallString" '"$INSTDIR\\uninstall.exe"'
  WriteRegDWORD HKCU "\${UNINST_KEY}" "NoModify" 1
  WriteRegDWORD HKCU "\${UNINST_KEY}" "NoRepair" 1

  CreateDirectory "$SMPROGRAMS\\\${PRODUCT_NAME}"
  CreateShortcut "$SMPROGRAMS\\\${PRODUCT_NAME}\\\${PRODUCT_NAME}.lnk" "$INSTDIR\\bootstrap.cmd"
  CreateShortcut "$SMPROGRAMS\\\${PRODUCT_NAME}\\Repair Gentle-Vanguard.lnk" "$INSTDIR\\repair.cmd"
  CreateShortcut "$SMPROGRAMS\\\${PRODUCT_NAME}\\Uninstall.lnk" "$INSTDIR\\uninstall.exe"
  WriteUninstaller "$INSTDIR\\uninstall.exe"
SectionEnd

Section "Uninstall"
  SetOutPath "$SYSDIR"
  ReadRegStr $0 HKCU "\${UNINST_KEY}" "InstallLocation"
  StrCmp $0 "$INSTDIR" 0 failed
  InitPluginsDir
  File "/oname=$PLUGINSDIR\\cleanup.mts" "${join(ROOT, 'src', 'installer', 'remove-dependencies.ts')}"
  File "/oname=$PLUGINSDIR\\inventory.json" "${manifest}"
  nsExec::ExecToLog 'node.exe --experimental-strip-types "$PLUGINSDIR\\cleanup.mts" "$INSTDIR" "$PLUGINSDIR\\inventory.json"'
  Pop $0
  StrCmp $0 "0" cleaned
  failed:
    MessageBox MB_OK|MB_ICONSTOP "Se detuvo la desinstalación. Revisá la ruta y la versión de Node.js (22.18 o posterior)." /SD IDOK
    SetErrorLevel 1
    Abort
  cleaned:
  Delete "$INSTDIR\\uninstall.exe"
  RMDir "$INSTDIR"
  StrCpy $1 "$SMPROGRAMS\\\${PRODUCT_NAME}"
  System::Call 'kernel32::GetFileAttributesW(w r1) i.r2'
  IntOp $3 $2 & 0x410
  IntCmp $3 16 shortcuts done done
  shortcuts:
  Delete "$1\\\${PRODUCT_NAME}.lnk"
  Delete "$1\\Repair Gentle-Vanguard.lnk"
  Delete "$1\\Uninstall.lnk"
  RMDir "$1"
  done:
  DeleteRegKey HKCU "\${UNINST_KEY}"
SectionEnd
`;
  writeFileSync(nsiPath, '\uFEFF' + nsi, 'utf8');
}

function main(): void {
  const pkg = readJsonOrThrow<{ version: string }>(join(ROOT, 'package.json'));
  const version = pkg.version;
  if (
    !/^\d+\.\d+\.\d+$/.test(version) ||
    version.split('.').some((part) => Number(part) > 65535) ||
    readFileSync(join(ROOT, 'VERSION'), 'utf8').trim() !== version
  ) {
    throw new Error('Expected a Windows-compatible release version matching VERSION');
  }
  const makensis = dryRun ? null : findMakensis();
  if (!dryRun && !makensis) throw Error('NSIS 3+ is required to build the installer');
  mkdirSync(DIST_DIR, { recursive: true });

  console.log('');
  console.log('========================================');
  console.log(`  Gentle-Vanguard Installer Builder v${version}`);
  console.log('========================================');
  console.log('');

  // Phase 1: Stage payload
  step('Phase 1: Staging payload (public distribution, no secrets)');
  const staged = stagePayload(
    ROOT,
    STAGE_DIR,
    args.includes('--public-source') ? 'public' : 'private',
  );
  ok(`${staged.copiedEntries.length} entries staged -> ${STAGE_DIR}`);
  if (staged.skippedSecretPaths.length > 0)
    ok(`Refused secret paths: ${staged.skippedSecretPaths.join(', ')}`);

  // Phase 2: bootstrap.cmd + repair.cmd shims
  step('Phase 2: Writing bootstrap.cmd and repair.cmd');
  writeFileSync(join(STAGE_DIR, 'bootstrap.cmd'), setupCmd(false), 'utf8');
  writeFileSync(join(STAGE_DIR, 'repair.cmd'), setupCmd(true), 'utf8');
  ok('bootstrap.cmd + repair.cmd written');

  // Phase 3: Generate NSI
  step('Phase 3: Generating NSIS script');
  const nsiPath = join(BUILD_DIR, 'gentle-vanguard-installer.nsi');
  generateNsi({ version, stageDir: STAGE_DIR, nsiPath });
  ok(`NSI generated: ${nsiPath}`);

  if (!makensis) {
    step('DRY RUN: skipping makensis');
    return;
  }

  // Phase 4: Compile
  step('Phase 4: Compiling installer');
  const build = runSync(makensis, ['/V2', nsiPath], { timeout: 300000 });
  if (build.status !== 0) {
    console.error(
      '  [ERROR] NSIS build failed',
      build.error?.message || build.stderr || build.stdout,
    );
    process.exit(1);
  }

  // Phase 5: Verify output exists
  const installerPath = join(DIST_DIR, `Gentle-Vanguard-Setup-${version}.exe`);
  if (!existsSync(installerPath)) {
    console.error(`  [ERROR] Expected installer not found: ${installerPath}`);
    process.exit(1);
  }
  // Phase 6: Optional Authenticode signing (honest skip when unconfigured)
  step('Phase 6: Code signing');
  const { signing: sign, checksum } = finalizeInstaller(installerPath, () =>
    trySignInstaller(installerPath),
  );
  if (sign.status === 'signed') ok(`Signed: ${sign.detail}`);
  else if (sign.status === 'skipped') console.log(`  [SKIP] ${sign.detail}`);
  ok(`Installer: ${installerPath}`);
  ok(`SHA256: ${checksum}`);

  step('Build complete');
}

main();
