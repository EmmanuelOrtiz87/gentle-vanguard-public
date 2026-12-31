import { readdirSync, lstatSync } from 'node:fs';
import { join } from 'node:path';
import { readJsonOrNull } from '../core/json-io.js';
import { LOCAL_EDITORIAL_MODEL } from '../agents/editorial-local.js';

const modes = ['plain', 'schema', 'extract'] as const;
const states = new Set([
  'verified',
  'skipped',
  'timeout',
  'unavailable',
  'model-mismatch',
  'unfinished',
  'length',
  'abnormal-stop',
  'wrong-role',
  'tool-call',
  'missing-content',
  'invalid-json',
  'wrong-shape',
  'ticket-mismatch',
  'total-mismatch',
  'units-mismatch',
  'ticket+total-mismatch',
  'ticket+units-mismatch',
]);
const week = 7 * 24 * 60 * 60 * 1000;
type Attempt = { index: number; mode: (typeof modes)[number]; state: string };
type Report = { generatedAt: string; model: string; attempts: Attempt[] };

// Only the newest complete diagnostic. Do not infer routing quality from a lab score.
export function localModelEvidence(observed: string | null, root: string, now = Date.now()) {
  if (observed !== LOCAL_EDITORIAL_MODEL) return;
  return recentLocalProbes(root, now)?.reports[0];
}

export function recentLocalProbes(root: string, now = Date.now()) {
  const dir = join(root, '.runtime', 'local-reliability');
  try {
    if (!lstatSync(dir).isDirectory()) return;
    const files = readdirSync(dir, { withFileTypes: true }).filter(
      (entry) =>
        entry.isFile() &&
        /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\.json$/.test(entry.name),
    );
    // Bound disk reads on the delegation path. No result is preferable to a partial search.
    if (files.length > 256) return;
    const reports: NonNullable<ReturnType<typeof summarizeLocalProbe>>[] = [];
    for (const file of files) {
      const path = join(dir, file.name);
      const info = lstatSync(path);
      if (!info.isFile() || info.size > 32768 || info.mtimeMs < now - week) continue;
      const summary = summarizeLocalProbe(readJsonOrNull<Report>(path), now);
      if (summary) reports.push(summary);
    }
    reports.sort((a, b) => b.generatedAt.localeCompare(a.generatedAt));
    return { reports, excluded: files.length - reports.length };
  } catch {
    // Missing or unreadable diagnostics must never affect the delegation outcome.
    return undefined;
  }
}

export function summarizeLocalProbe(report: Report | null, now: number) {
  if (
    !report ||
    report.model !== LOCAL_EDITORIAL_MODEL.slice(7) ||
    typeof report.generatedAt !== 'string' ||
    !Array.isArray(report.attempts) ||
    report.attempts.length !== 12
  )
    return;
  const stamp = Date.parse(report.generatedAt);
  if (
    !Number.isFinite(stamp) ||
    new Date(stamp).toISOString() !== report.generatedAt ||
    stamp > now ||
    now - stamp > week
  )
    return;
  const seen = new Set<string>();
  let stopped = false;
  for (const a of report.attempts) {
    if (
      !a ||
      !Number.isInteger(a.index) ||
      a.index < 0 ||
      a.index >= 4 ||
      !modes.includes(a.mode) ||
      !states.has(a.state)
    )
      return;
    const key = a.mode + ':' + a.index;
    if (seen.has(key) || stopped !== (a.state === 'skipped')) return;
    seen.add(key);
    if (['timeout', 'unavailable', 'model-mismatch'].includes(a.state)) stopped = true;
  }
  function counts(rows: Attempt[]) {
    const skipped = rows.filter((a) => a.state === 'skipped').length;
    return {
      attempted: rows.length - skipped,
      verified: rows.filter((a) => a.state === 'verified').length,
      skipped,
    };
  }
  return {
    source: 'local-reliability',
    model: LOCAL_EDITORIAL_MODEL,
    generatedAt: report.generatedAt,
    ageSeconds: Math.floor((now - stamp) / 1000),
    ...counts(report.attempts),
    byMode: modes.map((mode) => ({
      mode,
      ...counts(report.attempts.filter((a) => a.mode === mode)),
    })),
  };
}
