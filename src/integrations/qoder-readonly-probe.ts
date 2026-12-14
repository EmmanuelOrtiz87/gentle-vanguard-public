/** Explicit, bounded Qoder CLI reading evidence; never run during default observation. */
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSync } from '../core/run-command.js';

const scope = 'Qoder CLI Read only; not desktop, MCP, write or delegation qualification';

export function assessQoderRead(
  status: number | null,
  stdout: string,
  expected: string,
  errorCode?: string,
) {
  if (errorCode === 'ETIMEDOUT')
    return { qualified: false, scope, reason: 'Qoder reading probe timed out' };
  if (status !== 0 || errorCode)
    return { qualified: false, scope, reason: 'Qoder reading command failed' };
  try {
    const result = JSON.parse(stdout);
    if (
      result.subtype === 'success' &&
      result.is_error === false &&
      typeof result.result === 'string' &&
      result.result.trim() === expected
    )
      return { qualified: true, scope, reason: 'Returned the nonce available only in the fixture' };
  } catch {
    // Invalid output is evidence of an unqualified operation, never a synthetic PASS.
  }
  return { qualified: false, scope, reason: 'No accepted reading of the fixture nonce' };
}

export function probeQoderRead() {
  const start = performance.now();
  const recordedAt = new Date().toISOString();
  const appData = process.env.APPDATA;
  const entry = appData
    ? join(appData, 'npm/node_modules/@qoder-ai/qodercli/bundle/qodercli.js')
    : '';
  if (process.platform !== 'win32' || !entry || !existsSync(entry))
    return {
      recordedAt,
      durationMs: Math.round(performance.now() - start),
      result: {
        qualified: false,
        scope,
        reason: 'Installed Windows npm Qoder entrypoint unavailable',
      },
    };
  const fixtureDir = mkdtempSync(join(tmpdir(), 'gv-qoder-read-'));
  const fixture = join(fixtureDir, 'fixture.txt');
  const nonce = `GV_QODER_READ_${randomUUID()}`;
  writeFileSync(fixture, nonce, { flag: 'wx' });
  // The nonce never appears in argv, project instructions or the fixture filename.
  const command = runSync(
    process.execPath,
    [
      entry,
      '-p',
      'Use Read to read fixture.txt in the current directory and return its content exactly. No other files, tools, changes or delegation.',
      '--output-format',
      'json',
      '--tools',
      'Read',
      '--permission-mode',
      'default',
      '--no-session-persistence',
      '--strict-mcp-config',
      '--mcp-config',
      '{"mcpServers":{}}',
      '--max-model-request-retries',
      '0',
      '--max-output-tokens',
      '300',
    ],
    { cwd: fixtureDir, timeout: 60000, maxBuffer: 2 * 1024 * 1024 },
  );
  return {
    recordedAt,
    durationMs: Math.round(performance.now() - start),
    result: assessQoderRead(
      command.status,
      command.stdout,
      nonce,
      (command.error as NodeJS.ErrnoException | null)?.code,
    ),
  };
}
