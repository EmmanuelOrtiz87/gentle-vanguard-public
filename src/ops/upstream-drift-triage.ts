/**
 * Upstream drift triage — reminder de seguimiento (BL-2026-11-16).
 *
 * El gap detectado en la absorción 2026-11-16: `upstream-watch` DETECTA los
 * drifts mecánicamente, pero la absorción conceptual era manual y se
 * atrasó semanas (drifts desde 2026-10-21 sin procesar hasta el 11-16).
 * Este paso (lazy en autostart) hace el follow-through visible: si la
 * última corrida del watcher reportó drifts posteriores al último triage,
 * lo recuerda. NO bloquea: es un recordatorio, no un gate.
 *
 * Uso:
 *   npx tsx src/ops/upstream-drift-triage.ts           # recordatorio
 *   npx tsx src/ops/upstream-drift-triage.ts --mark    # registra triage hecho
 */
import { readJsonOrNull } from '../core/json-io.js';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

export interface TriageDecision {
  remind: boolean;
  reason: string;
}

const WATCH_DIR = join(resolve(process.cwd()), '.runtime', 'upstream-watch');
const LAST_RUN = join(WATCH_DIR, 'last-run.json');
const LAST_TRIAGE = join(WATCH_DIR, 'last-triage.json');

interface WatchReport {
  checkedAt?: string;
  drifts?: number;
  lastDrift?: { checkedAt: string; drifts: number };
  failedFetches?: number;
  failedDeliveries?: number;
}

/** Decisión pura: recordar si hay drifts de una corrida posterior al último triage. */
export function decideReminder(
  lastRun: WatchReport | null,
  lastTriage: { processedThrough?: string } | null,
): TriageDecision {
  if (!lastRun || !lastRun.checkedAt) return { remind: false, reason: 'sin corrida del watcher' };
  const reasons: string[] = [];
  if (lastRun.failedFetches || lastRun.failedDeliveries) {
    reasons.push(
      `Consulta incompleta (${lastRun.failedFetches ?? 0} fuentes fallidas, ${lastRun.failedDeliveries ?? 0} entregas pendientes). Reintentar con npm run upwatch.`,
    );
  }
  const drift = lastRun.drifts ? lastRun : lastRun.lastDrift;
  if (
    drift?.drifts &&
    drift.checkedAt &&
    (!lastTriage?.processedThrough || lastTriage.processedThrough < drift.checkedAt)
  ) {
    reasons.push(
      `${drift.drifts} cambio(s) en la última alerta del ${drift.checkedAt.slice(0, 10)}. Revisá .runtime/upstream-watch/alerts.md y los tickets de Nexus antes de actualizar.`,
    );
  }
  return { remind: reasons.length > 0, reason: reasons.join(' ') || 'sin revisiones pendientes' };
}

type Source = { id: string; sig: string; changedAt: string };
type Checkpoint = {
  processedThrough?: string;
  reviewed?: Record<string, { sig: string; changedAt: string; evidence: string }>;
};

function readCheckpoint(root: string) {
  const dir = join(root, '.runtime', 'upstream-watch');
  const report = readJsonOrNull<WatchReport>(join(dir, 'last-run.json'));
  const file = join(dir, 'last-triage.json');
  const triage = readJsonOrNull<Checkpoint>(file);
  const state = readJsonOrNull<{ checkedAt: string; sources: Source[] }>(join(dir, 'state.json'));
  return { file, report, triage, state };
}

/** A partial decision must never advance the global watermark. */
export function reviewSource(root: string, id: string, sig: string, evidence: string) {
  const { file, report, triage, state } = readCheckpoint(root);
  const source = state?.sources?.find((s) => s.id === id);
  if (
    !triage?.processedThrough ||
    !report?.checkedAt ||
    state?.checkedAt !== report.checkedAt ||
    report.failedDeliveries ||
    report.failedFetches ||
    !source?.changedAt ||
    source.changedAt <= triage.processedThrough ||
    source.sig !== sig ||
    !/^[a-f0-9]{16}$/.test(sig)
  )
    throw Error('Fuente, firma o corrida incompleta. Revisá state.json y last-run.json.');
  if (
    !/^docs\/[\w/-]+\.md$/.test(evidence) ||
    !readFileSync(join(root, evidence), 'utf8').includes(id + '@' + sig)
  )
    throw Error('Falta la referencia fuente@firma en el documento de evidencia.');
  const reviewed = { ...triage.reviewed, [id]: { sig, changedAt: source.changedAt, evidence } };
  writeFileSync(file, JSON.stringify({ ...triage, reviewed }, null, 2));
}

export function pendingReview(root: string) {
  const { report, triage, state } = readCheckpoint(root);
  if (
    triage?.reviewed &&
    triage.processedThrough &&
    report?.checkedAt &&
    state?.checkedAt === report.checkedAt &&
    Array.isArray(state.sources)
  ) {
    const through = triage.processedThrough;
    const changes = state.sources.filter((s) => s.changedAt > through);
    const drift = report.drifts ? report : report.lastDrift;
    if (
      changes.length &&
      drift?.checkedAt &&
      changes.filter((s) => s.changedAt === drift.checkedAt).length === drift.drifts
    ) {
      const pending = changes.filter((s) => {
        const receipt = triage.reviewed?.[s.id];
        return receipt?.sig !== s.sig || receipt.changedAt !== s.changedAt;
      });
      const failures = decideReminder({ ...report, drifts: 0, lastDrift: undefined }, triage);
      if (!pending.length) return failures;
      return {
        remind: true,
        reason: [
          failures.remind ? failures.reason : '',
          'Fuentes pendientes en Nexus: ' + pending.map((s) => s.id).join(', '),
        ]
          .filter(Boolean)
          .join(' '),
      };
    }
  }
  return decideReminder(report, triage);
}

function main(): number {
  const argv = process.argv.slice(2);
  if (argv[0] === '--source') {
    if (argv.length !== 4) throw Error('Uso: --source <id> <firma> <docs/ruta.md>');
    reviewSource(process.cwd(), argv[1], argv[2], argv[3]);
  }
  if (argv.includes('--mark')) {
    const lastRun = readJsonOrNull<WatchReport>(LAST_RUN);
    if (!lastRun?.checkedAt) {
      console.error('[UPSTREAM-TRIAGE] No hay una corrida para marcar.');
      return 1;
    }
    writeFileSync(
      LAST_TRIAGE,
      JSON.stringify(
        { processedThrough: lastRun.checkedAt, markedAt: new Date().toISOString() },
        null,
        2,
      ),
    );
    console.log('[UPSTREAM-TRIAGE] triage registrado');
    return 0;
  }
  const decision = pendingReview(process.cwd());
  if (decision.remind) {
    console.log(`[UPSTREAM-TRIAGE] ${decision.reason}`);
  }
  return 0;
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === resolve(import.meta.filename ?? process.argv[1])
) {
  process.exitCode = main();
}
