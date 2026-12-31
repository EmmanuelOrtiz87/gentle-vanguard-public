#!/usr/bin/env node

import { existsSync, readFileSync, writeFileSync } from 'fs';
import { dirname } from 'path';
import { setTimeout as delay } from 'node:timers/promises';
import { containedPath } from '../core/contained-path.js';
import { fileURLToPath } from 'url';
import { runSync } from '../core/run-command.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

interface ServerState {
  ConsecutiveFailures: number;
  LastFailure: { Timestamp: string; Reason: string } | null;
}

interface GateGuardState {
  [server: string]: ServerState;
}

interface HealthResult {
  Server: string;
  Status: 'healthy' | 'unhealthy';
  LatencyMs: number;
  LastFailure: { Timestamp: string; Reason: string } | null;
  Reason?: string;
}

function probeCodegraph(): number | null {
  const result = runSync('codegraph', ['status'], { stdio: 'pipe', timeout: 10000 });
  return result.error || result.signal ? null : result.status;
}

/** Health checks must validate the receipt, even for a successful CLI exit. */
export function healthyCodegraph(output: string): boolean {
  try {
    const data = JSON.parse(output);
    return data?.Server === 'codegraph' && data.Status === 'healthy';
  } catch {
    return false;
  }
}

export async function checkCodegraph(
  server: string,
  retry: boolean,
  probe: () => number | null = probeCodegraph,
  root = __dirname,
): Promise<HealthResult> {
  if (server !== 'codegraph')
    throw new Error('GateGuard solo admite codegraph. Usá mcp:probe para otros servidores.');
  const stateFile = () => containedPath(root, '.gateguard-state.json', 'file');
  const state: GateGuardState = existsSync(stateFile())
    ? JSON.parse(readFileSync(stateFile(), 'utf8'))
    : {};
  if (!state || typeof state !== 'object' || Array.isArray(state))
    throw new Error('Estado de GateGuard inválido');
  const previous = state.codegraph ?? { ConsecutiveFailures: 0, LastFailure: null };
  if (!Number.isSafeInteger(previous.ConsecutiveFailures) || previous.ConsecutiveFailures < 0)
    throw new Error('Contador de GateGuard inválido');
  if (previous.ConsecutiveFailures >= 3) {
    return {
      Server: server,
      Status: 'unhealthy',
      LatencyMs: 0,
      LastFailure: previous.LastFailure,
      Reason: 'Marked unhealthy after 3 consecutive failures',
    };
  }
  const start = Date.now();
  let reason: string | null = null;
  const attempts = retry && previous.ConsecutiveFailures === 0 ? 2 : 1;
  for (let attempt = 0; attempt < attempts; attempt++) {
    if (attempt) await delay(500);
    try {
      const status = probe();
      reason = status === 0 ? null : `codegraph status returned exit code ${status}`;
      if (reason === null) break;
    } catch {
      reason = 'No se pudo ejecutar codegraph status';
    }
  }
  const failure = reason === null ? null : { Timestamp: new Date().toISOString(), Reason: reason };
  state.codegraph = {
    ConsecutiveFailures: failure ? previous.ConsecutiveFailures + 1 : 0,
    LastFailure: failure,
  };
  writeFileSync(stateFile(), JSON.stringify(state, null, 2), 'utf8');
  return {
    Server: server,
    Status: failure ? 'unhealthy' : 'healthy',
    LatencyMs: Date.now() - start,
    LastFailure: failure,
  };
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const flags = args.filter((a) => a === '--retry' || a === '-Retry');
  const positional = args.filter((a) => a !== '--retry' && a !== '-Retry');
  if (
    flags.length > 1 ||
    positional.length !== 2 ||
    !['--server', '-Server'].includes(positional[0])
  )
    throw new Error('Uso: gateguard-mcp.ts --server codegraph [--retry]');
  const result = await checkCodegraph(positional[1], flags.length === 1);
  console.log(JSON.stringify(result));
  if (result.Status !== 'healthy') process.exitCode = 1;
}

if (process.argv[1] === __filename) {
  void main().catch(() => {
    console.error(
      'GateGuard requiere --server codegraph y estado local válido. Para otros servidores usá mcp:probe.',
    );
    process.exitCode = 2;
  });
}
