import { pathToFileURL } from 'node:url';
import { recentLocalProbes } from '../orchestration/local-model-evidence.js';
import { LOCAL_EDITORIAL_MODEL } from '../agents/editorial-local.js';

export function history(root: string, now = Date.now()) {
  const data = recentLocalProbes(root, now);
  if (!data) return { status: 'unavailable' as const };
  // Old receipts have no run id. Never choose the better of two conflicting copies.
  const groups = new Map<string, typeof data.reports>();
  for (const report of data.reports) {
    const key = report.generatedAt;
    const group = groups.get(key) ?? [];
    group.push(report);
    groups.set(key, group);
  }
  const unique: typeof data.reports = [];
  let conflicts = 0,
    copies = 0;
  for (const rows of groups.values()) {
    const first = rows[0];
    if (rows.some((row) => JSON.stringify(row.byMode) !== JSON.stringify(first.byMode))) {
      conflicts += rows.length;
      continue;
    }
    copies += rows.length - 1;
    unique.push(first);
  }
  const byMode =
    unique[0]?.byMode.map(({ mode }, i) => {
      let attempted = 0,
        verified = 0,
        skipped = 0,
        perfectRuns = 0;
      for (const report of unique) {
        const row = report.byMode[i];
        attempted += row.attempted;
        verified += row.verified;
        skipped += row.skipped;
        if (row.verified === 4) perfectRuns++;
      }
      return { mode, attempted, verified, skipped, perfectRuns };
    }) ?? [];
  return {
    status: unique.length ? 'observed' : 'empty',
    model: LOCAL_EDITORIAL_MODEL,
    windowDays: 7,
    runs: unique.length,
    excluded: data.excluded,
    conflicts,
    copies,
    byMode,
    observations: unique.map(({ generatedAt, byMode }) => ({ generatedAt, byMode })),
  };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.length !== 2) throw Error('Usage: npm run models:history');
  const report = history(process.cwd());
  console.log(JSON.stringify(report));
  if (report.status !== 'observed') process.exitCode = 1;
}
