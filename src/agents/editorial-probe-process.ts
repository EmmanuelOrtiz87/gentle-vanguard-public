import type { SpawnSyncReturns } from 'node:child_process';

type ProbeProcess = Pick<SpawnSyncReturns<unknown>, 'status' | 'signal' | 'error'>;

/** A JSON receipt is only evidence if the child actually completed successfully. */
export function probeProcessFailed(result: ProbeProcess): boolean {
  return result.status !== 0 || result.signal !== null || result.error !== undefined;
}
