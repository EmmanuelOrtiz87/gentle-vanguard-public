#!/usr/bin/env node
/**
 * upstream-watch — watcher autónomo de evolución upstream (mandate owner 2026-10-21:
 * "dejemos todo autónomo, autoaprendido, autorregistrado, autoevolucionado").
 *
 * Que hace: cada corrida (diaria, tarea oculta) hace 1 GET con un reintento transitorio por URL viva declarada en
 * config/upstream-watch.json, calcula la firma sha256 del contenido y compara contra
 * `.runtime/upstream-watch/state.json`. Si un source cambió desde la última corrida
 * REPORTADA:
 *   1. auto-abre un ticket en Nexus backlog (task/gap) con la evidencia (auto-registro)
 *   2. appendea `.runtime/upstream-watch/alerts.md` con las URLs y el doc de absorción
 *   3. actualiza el state (no re-abre el ticket al día siguiente: sólo 1 alerta por drift)
 *
 * Primera corrida: sólo graba state sin alertar (baseline inicial).
 * Sin red / source falla: exit 0 silencioso (la próxima corrida reintenta; nunca bloquea).
 *
 * Egress LOCAL-FIRST (ADR-0017): mínimo, diario, declarado en el config — es el precio
 * de que el stack se aprenda solo las evoluciones de sus fuentes de verdad.
 *
 * Uso:
 *   npm run upwatch               — corrida única (smoke o manual)
 *   npm run upwatch -- --quiet    — ninguna impresión (para schtasks)
 *   npm run upwatch:register      — registra tarea diaria oculta (08:00 hora local)
 *
 * procesos-ocultos: registro igual que ctx7-digest (wscript sin consola en la sesión del usuario).
 */
import { existsSync, mkdirSync, writeFileSync, appendFileSync } from 'fs';
import { createHash } from 'crypto';
import { join, resolve } from 'path';
import { fileURLToPath } from 'url';
import { readJsonOrThrow, readJsonOrNull } from '../core/json-io.js';
import { runSync } from '../../adapters/command-runner.js';
import { runNpxTsxSync } from '../core/run-command.js';

// Reprogramar el mismo identificador evita duplicar tareas en instalaciones existentes.
const TASK_NAME = 'GV-upstream-weekly-watch';

export interface WatchSource {
  id: string;
  label: string;
  urls: string[];
  absorptionDoc?: string;
  review?: string;
  format?: 'github-release';
}
interface WatchConfig {
  version: number;
  sources: WatchSource[];
}
export interface SourceState {
  id: string;
  sig: string;
  changedAt: string;
  tag?: string;
}
export interface WatchState {
  version: 1;
  checkedAt: string;
  sources: SourceState[];
}

// ------------------------------------------------------------- firma + diff (puros, tests)

/** Firma de un source: sha256 del contenido concatenado, normalizado CRLF→LF. */
export function sourceSig(contents: string[]): string {
  const h = createHash('sha256');
  for (const c of contents) h.update(c.replace(/\r\n/g, '\n'));
  return h.digest('hex').slice(0, 16);
}

/** Sources cuyo sig cambió respecto al state previo (sólo los ya conocidos). */
export function changedSources(prev: SourceState[], next: SourceState[]): string[] {
  const map = new Map(prev.map((s) => [s.id, s.sig]));
  return next
    .filter((n) => {
      const p = map.get(n.id);
      return p !== undefined && p !== n.sig;
    })
    .map((n) => n.id);
}

export function buildAlertBody(
  source: WatchSource,
  prevSig: string,
  nextSig: string,
  date: string,
  previousTag?: string,
  tag?: string,
): string[] {
  return [
    `## ${date} — ${source.id} (${source.label})`,
    ...(tag ? [`Versión: ${previousTag ?? 'sin etiqueta previa'} → ${tag}`] : []),
    ...(source.review ? [`Qué comprobar: ${source.review}`] : []),
    `sig previa: ${prevSig} → sig actual: ${nextSig}`,
    ...source.urls.map((u) => `- ${u}`),
    source.absorptionDoc
      ? `doc de absorción vigente: ${source.absorptionDoc}`
      : '(sin doc de absorción declarada)',
    'Acción: fetch de las URLs, diff conceptual contra el doc vigente, decidir absorción (parche/docs) y cerrar el ticket con la nota.',
    '',
  ];
}

// ---------------------------------------------------------------- entrega auto-registro

function openBacklogTicket(
  sourceId: string,
  body: string,
  root: string,
): { ok: boolean; detail: string } {
  const title = `upstream-watch: drift en '${sourceId}' — evaluar absorción`;
  const r = runNpxTsxSync(
    fileURLToPath(new URL('../cli/backlog.ts', import.meta.url)),
    [
      'add',
      '--title',
      title,
      '--type',
      'gap',
      '--description',
      body,
      '--source',
      'upstream-watch',
      '--tags',
      `upstream,${sourceId}`,
    ],
    { timeout: 15000, cwd: root, stdio: 'pipe' },
  );
  const out = `${r.stdout?.toString() ?? ''}${r.stderr?.toString() ?? ''}`;
  const ok = r.status === 0 && /BL-[A-Z0-9]+-[A-Z0-9]+/.test(out);
  return {
    ok,
    detail: ok
      ? out.match(/BL-[A-Z0-9]+-[A-Z0-9]+/)![0]
      : out.trim().slice(0, 200) || `exit ${r.status}`,
  };
}

// ------------------------------------------------------------------------ main

export function releaseContent(raw: string): string {
  const release = JSON.parse(raw);
  if (typeof release.tag_name !== 'string' || !release.tag_name)
    throw new Error('Invalid release metadata');
  return JSON.stringify({
    tag: release.tag_name,
    target: release.target_commitish,
    publishedAt: release.published_at,
    body: release.body,
    url: release.html_url,
  });
}

export async function runUpstreamWatch(
  argv: readonly string[],
  dependencies: {
    root?: string;
    notify?: (message: string) => boolean;
    fetch?: typeof fetch;
    deliver?: (source: string, body: string) => { ok: boolean; detail: string };
  } = {},
): Promise<number> {
  const ROOT = resolve(dependencies.root ?? process.cwd());
  const CONFIG_PATH = join(ROOT, 'config', 'upstream-watch.json');
  const STATE_PATH = join(ROOT, '.runtime', 'upstream-watch', 'state.json');
  const ALERTS_PATH = join(ROOT, '.runtime', 'upstream-watch', 'alerts.md');
  const fetchSource = dependencies.fetch ?? fetch;
  const deliver = dependencies.deliver ?? ((id, body) => openBacklogTicket(id, body, ROOT));
  const quiet = argv.includes('--quiet');
  const log = (m: string) => {
    if (!quiet) console.error(m);
  };

  if (!existsSync(CONFIG_PATH)) {
    log('[upwatch] sin config/upstream-watch.json — nada');
    return 0;
  }
  const cfg = readJsonOrThrow<WatchConfig>(CONFIG_PATH);
  if (!Array.isArray(cfg.sources) || cfg.sources.length === 0) {
    log('[upwatch] config sin sources');
    return 0;
  }

  const state: WatchState = existsSync(STATE_PATH)
    ? readJsonOrThrow<WatchState>(STATE_PATH)
    : { version: 1, checkedAt: '', sources: [] };
  const reportPath = join(ROOT, '.runtime', 'upstream-watch', 'last-run.json');
  type Drift = { checkedAt: string; drifts: number };
  const prior = readJsonOrNull<Drift & { lastDrift?: Drift }>(reportPath);
  const now = new Date().toISOString();

  const nextStates: SourceState[] = [];
  const notices: string[] = [];
  const drifts: Array<{ source: WatchSource; prevSig: string; nextSig: string }> = [];
  let fetched = 0;
  const failedSources: string[] = [];
  let failedFetches = 0;
  let failedDeliveries = 0;

  for (const source of cfg.sources) {
    const contents: string[] = [];
    let failed = false;
    for (const url of source.urls) {
      let received = false;
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const res = await fetchSource(url, {
            signal: AbortSignal.timeout(20000),
            headers: { 'user-agent': 'gv-upstream-watch/1' },
          });
          if (!res.ok) {
            if (res.status >= 500 && attempt === 0) continue;
            break;
          }
          const text = await res.text();
          contents.push(source.format === 'github-release' ? releaseContent(text) : text);
          fetched++;
          received = true;
          break;
        } catch (error) {
          log(`[upwatch] ${source.id} · intento ${attempt + 1}: ${String(error)}`);
          if (error instanceof SyntaxError) break;
        }
      }
      if (!received) {
        failed = true;
        break;
      }
    }
    if (failed || contents.length < source.urls.length) {
      failedFetches++;
      failedSources.push(source.id);
      log(
        `[upwatch] ⚠️ ${source.id}: fetch incompleto (${contents.length}/${source.urls.length}) — reintentará la próxima corrida`,
      );
      const keep = state.sources.find((s) => s.id === source.id);
      if (keep) nextStates.push(keep); // conserva el state previo (sin alerta falsa)
      continue;
    }
    const sig = sourceSig(contents);
    const prev = state.sources.find((s) => s.id === source.id);
    const tag =
      source.format === 'github-release' ? (JSON.parse(contents[0]).tag as string) : undefined;
    nextStates.push({
      id: source.id,
      sig,
      changedAt: prev?.sig === sig ? prev.changedAt : now,
      tag,
    });
    log(
      `[upwatch] ${prev && prev.sig !== sig ? '🔁' : '·'} ${source.id}: ${prev?.sig ?? 'baseline'} → ${sig}`,
    );
    if (prev && prev.sig !== sig) drifts.push({ source, prevSig: prev.sig, nextSig: sig });
  }

  // auto-registro: 1 backlog ticket por drift (sólo los del state previo; baseline no alerta)
  for (const d of drifts) {
    const tag = nextStates.find((s) => s.id === d.source.id)?.tag;
    const previous = state.sources.find((s) => s.id === d.source.id)?.tag;
    const name = d.source.label.split(' · ')[0];
    notices.push(tag ? `${name} ${tag}${previous === tag ? ' (notas modificadas)' : ''}` : name);
    const body = buildAlertBody(
      d.source,
      d.prevSig,
      d.nextSig,
      now.slice(0, 10),
      previous,
      tag,
    ).join('\n');
    mkdirSync(join(ROOT, '.runtime', 'upstream-watch'), { recursive: true });
    appendFileSync(ALERTS_PATH, body, 'utf-8');
    let t: { ok: boolean; detail: string };
    try {
      t = deliver(d.source.id, body);
    } catch (error) {
      t = { ok: false, detail: String(error) };
    }
    if (!t.ok) {
      failedDeliveries++;
      const old = state.sources.find((s) => s.id === d.source.id);
      const at = nextStates.findIndex((s) => s.id === d.source.id);
      if (old && at >= 0) nextStates[at] = old; // Only acknowledged delivery advances the baseline.
    }
    log(
      `[upwatch] ${t.ok ? 'registrado' : 'pendiente; se reintentará'} (${d.source.id}): ${t.detail}`,
    );
  }

  state.checkedAt = now;
  state.sources = nextStates;
  mkdirSync(join(ROOT, '.runtime', 'upstream-watch'), { recursive: true });
  writeFileSync(STATE_PATH, JSON.stringify(state, null, 2), 'utf-8');
  const lastDrift = drifts.length
    ? { checkedAt: now, drifts: drifts.length }
    : prior?.drifts
      ? { checkedAt: prior.checkedAt, drifts: prior.drifts }
      : prior?.lastDrift;
  // Las notificaciones son complementarias. Un fallo de Windows no debe duplicar tickets.
  let notification: 'sent' | 'unavailable' | undefined;
  if (argv.includes('--notify') && (notices.length || failedFetches)) {
    if (failedFetches) notices.push(`Reintentar consulta de ${failedSources.join(', ')}`);
    try {
      notification = (dependencies.notify ?? notifyDesktop)(notices.join(' · '))
        ? 'sent'
        : 'unavailable';
    } catch (error) {
      notification = 'unavailable';
      log(`[upwatch] No se pudo mostrar el aviso local: ${String(error)}`);
    }
  }
  writeFileSync(
    reportPath,
    JSON.stringify(
      {
        lastDrift,
        notification,
        checkedAt: now,
        status: failedFetches || failedDeliveries ? 'degraded' : 'pass',
        fetched,
        drifts: drifts.length,
        failedFetches,
        failedSources,
        failedDeliveries,
      },
      null,
      2,
    ),
  );
  log(`[upwatch] state actualizado (${fetched} fetches, ${drifts.length} drift(s))`);
  return 0; // siempre 0: el watcher nunca rompe el pipeline; el drift vive en Nexus
}

// ------------------------------------------------------------------ scheduling

export function notifyDesktop(message: string, runCommand: typeof runSync = runSync): boolean {
  // La etiqueta de una publicación es externa. Nunca interpolarla como código ni como XML.
  const data = Buffer.from(message.slice(0, 360), 'utf8').toString('base64');
  const script = [
    "$ErrorActionPreference='Stop'",
    '[Windows.UI.Notifications.ToastNotificationManager,Windows.UI.Notifications,ContentType=WindowsRuntime] | Out-Null',
    '[Windows.UI.Notifications.ToastNotification,Windows.UI.Notifications,ContentType=WindowsRuntime] | Out-Null',
    '$xml=[Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText04)',
    "$lines=$xml.GetElementsByTagName('text')",
    "$lines.Item(0).InnerText='GentleVanguard · Actualizaciones para revisar'",
    `$lines.Item(1).InnerText=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${data}'))`,
    "$lines.Item(2).InnerText='Consultá .runtime/upstream-watch/alerts.md y el backlog de Nexus.'",
    "$id=(Get-StartApps -Name 'Windows PowerShell' | Where-Object Name -eq 'Windows PowerShell' | Select-Object -First 1).AppID",
    "if (!$id) { throw 'No hay identidad de notificación' }",
    '$notifier=[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($id)',
    "if ($notifier.Setting -ne 'Enabled') { throw 'Notificaciones desactivadas' }",
    '$notifier.Show([Windows.UI.Notifications.ToastNotification]::new($xml))',
  ].join('; ');
  return (
    runCommand('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      timeout: 15000,
      stdio: 'pipe',
    }).status === 0
  );
}

function quoteWindowsArg(value: string): string {
  return `"${value.replace(/"/g, '""')}"`;
}

export function buildVbs(taskName: string, scriptPath: string, root: string): string {
  const command = `${quoteWindowsArg(process.execPath)} --import tsx ${quoteWindowsArg(scriptPath)} --quiet --notify`;
  const esc = (v: string): string => v.replace(/"/g, '""');
  return (
    `' Hidden launcher for ${taskName} (pattern: src/infrastructure/bootstrap.ts)\r\n` +
    `Set shell = CreateObject("Wscript.Shell")\r\n` +
    `shell.CurrentDirectory = "${esc(root)}"\r\n` +
    `WScript.Quit shell.Run("${esc(command)}", 0, True)\r\n`
  );
}

export function registerDaily(root: string, runCommand: typeof runSync = runSync): boolean {
  const scriptPath = fileURLToPath(import.meta.url);
  mkdirSync(join(root, '.runtime'), { recursive: true });
  const vbsPath = join(root, '.runtime', 'gv-upstream-weekly-watch.vbs');
  writeFileSync(vbsPath, buildVbs(TASK_NAME, scriptPath, root), 'utf-8');
  const ps = (value: string) => `'${value.replace(/'/g, "''")}'`;
  const registration =
    `$ErrorActionPreference='Stop'; ` +
    `$action=New-ScheduledTaskAction -Execute 'wscript.exe' -Argument ${ps(quoteWindowsArg(vbsPath))} -WorkingDirectory ${ps(root)}; ` +
    `$trigger=New-ScheduledTaskTrigger -Daily -At '08:00'; ` +
    `$principal=New-ScheduledTaskPrincipal -UserId ([System.Security.Principal.WindowsIdentity]::GetCurrent().Name) -LogonType Interactive; ` +
    `$settings=New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 15); ` +
    `Register-ScheduledTask -TaskName ${ps(TASK_NAME)} -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force | Out-Null`;
  const native = runCommand(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', registration],
    { timeout: 15000, stdio: 'pipe' },
  );
  const ok =
    native.status === 0 ||
    runCommand(
      'schtasks',
      [
        '/Create',
        '/TN',
        TASK_NAME,
        '/TR',
        `${quoteWindowsArg('wscript.exe')} ${quoteWindowsArg(vbsPath)}`,
        '/SC',
        'DAILY',
        '/ST',
        '08:00',
        '/IT',
        '/F',
      ],
      { timeout: 15000, stdio: 'pipe' },
    ).status === 0;
  console.log(
    ok
      ? '[upwatch] Tarea diaria registrada a las 08:00 (hora local).'
      : '[upwatch] No se pudo registrar la tarea diaria.',
  );
  return ok;
}

const invoked = ['upstream-watch.ts', 'upstream-watch.js'].includes(
  process.argv[1]?.split(/[\\/]/).pop() ?? '',
);
if (invoked) {
  const argv = process.argv.slice(2);
  if (argv.includes('--register-daily') || argv.includes('--register-weekly')) {
    process.exitCode = registerDaily(resolve(process.cwd())) ? 0 : 1;
  } else {
    runUpstreamWatch(argv)
      .then((c) => {
        process.exitCode = c;
      })
      .catch((e: unknown) => {
        console.error(`[upwatch] fatal: ${e instanceof Error ? e.message : String(e)}`);
        process.exitCode = 1;
      });
  }
}
