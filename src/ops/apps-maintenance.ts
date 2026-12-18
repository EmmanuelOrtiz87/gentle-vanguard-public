import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const marker = (root: string) => join(root, '.runtime', 'apps-maintenance.until');

export function pausedUntil(root: string, now = Date.now()): number | undefined {
  let value: string;
  try {
    value = readFileSync(marker(root), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  const until = Date.parse(value.trim());
  if (!Number.isFinite(until))
    throw new Error('Fecha de mantenimiento inválida. Usá npm run apps:maintenance -- resume');
  return until > now ? until : undefined;
}

export function maintenance(root: string, args: string[], now = Date.now()) {
  const [action = 'status', duration] = args;
  if (action === 'status' && args.length <= 1) return pausedUntil(root, now);
  const minutes = Number(duration ?? 60);
  if (!(
    (action === 'resume' && args.length === 1) ||
    (action === 'pause' &&
      args.length <= 2 &&
      Number.isInteger(minutes) &&
      minutes >= 1 &&
      minutes <= 1440)
  )) {
    throw new Error('Uso: npm run apps:maintenance -- status | pause [1-1440] | resume');
  }
  mkdirSync(join(root, '.runtime'), { recursive: true });
  const file = marker(root);
  const temp = file + '.' + process.pid;
  const until = action === 'resume' ? 0 : now + minutes * 60000;
  writeFileSync(temp, new Date(until).toISOString());
  renameSync(temp, file);
  return until || undefined;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const until = maintenance(process.cwd(), process.argv.slice(2));
  console.log(
    until
      ? 'Arranques automáticos en pausa hasta ' +
          new Date(until).toLocaleString() +
          '. Los procesos activos siguen en ejecución.'
      : 'Sin pausa de mantenimiento. Rige la política habitual.',
  );
}
