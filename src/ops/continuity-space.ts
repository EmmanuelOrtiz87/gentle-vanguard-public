import { lstatSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveEngramDbPath } from '../knowledge/engram-paths.js';

export function requiredContinuitySpace(bytes: number): number {
  return 8 * 1024 ** 3 + 3 * bytes;
}

/** Preserve the larger D5 requirement when the checkpoint shares a working volume. */
export function continuityReserve(root: string, volume: string, env: NodeJS.ProcessEnv) {
  if (!env.LOCALAPPDATA) return 0;
  const base = join(env.LOCALAPPDATA, 'GentleVanguard', 'continuity-v1');
  if (!lstatSync(base, { throwIfNoEntry: false })) return 0;
  const device = statSync(volume).dev;
  const sharedTemp = statSync(tmpdir()).dev === device;
  let reserve = 0;
  for (const name of ['engram', 'nexus']) {
    const dir = join(base, name);
    if (!lstatSync(dir, { throwIfNoEntry: false })) continue;
    if (!sharedTemp && statSync(dir).dev !== device) continue;
    const db =
      name === 'engram' ? resolveEngramDbPath(env) : join(root, '.runtime', 'gentle-vanguard.db');
    const source = lstatSync(db);
    const wal = lstatSync(db + '-wal', { throwIfNoEntry: false });
    if (!source.isFile() || (wal && !wal.isFile())) throw Error('Invalid continuity source');
    reserve = Math.max(reserve, requiredContinuitySpace(source.size + (wal?.size ?? 0)));
  }
  return reserve;
}
