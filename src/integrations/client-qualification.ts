/** Read-only qualification. Configuration audits never certify model task execution. */
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { runSync, runNpxTsxSync } from '../core/run-command.js';
import { assessBinding } from '../knowledge/codex-binding.js';
import { auditTools } from './tool-interoperability-audit.js';
import {
  freshProbe,
  inventoryCoverage,
  qualificationExit,
  bindingObservation,
  memoryTransportObservation,
  type ProbeRecord,
} from './client-runtime-evidence.js';
import Database from 'better-sqlite3';
import { EventRepo } from '../database/nexus/repositories/EventRepo.js';
import { writeSessionConfig } from '../tools/opencode-session-scope.js';
import { activeId, activeClients, verifySurfaces } from './active-qualification.js';
import { probeLocalClient } from './local-client-probe.js';
import { passiveClientEvidence } from './passive-client-evidence.js';

/** v2 delegates asynchronously through subagent. Read real history; never replay v1 task. */
export function readV2Delegation(
  executable: string,
  parentID: string,
  run: typeof runSync = runSync,
) {
  const scope =
    'Historical native delegation and model inheritance for observed agents only; not a new SDD fixture';
  type Session = {
    id: string;
    parentID?: string;
    agent?: string;
    model?: { id: string; providerID: string };
    time?: { idle?: number; busy?: number };
  };
  type Message = {
    type: string;
    error?: unknown;
    time?: { completed?: number };
    content?: Array<{
      type: string;
      name?: string;
      text?: string;
      state?: {
        status?: string;
        input?: { agent?: string; model?: unknown };
        metadata?: { sessionID?: string };
      };
    }>;
  };
  if (!/^ses_[A-Za-z0-9]+$/.test(parentID))
    throw new Error('Supply an actual OpenCode parent session ID');
  const api = <T>(operation: string, id: string): T => {
    const args = ['api', operation, '--param', `sessionID=${id}`];
    if (operation === 'session.message.list')
      args.push('--param', 'limit=100', '--param', 'order=desc', '--param', 'type=assistant');
    const result = run(executable, args, { timeout: 10000, maxBuffer: 8 * 1024 * 1024 });
    if (result.status !== 0) throw new Error('Native history read failed');
    return JSON.parse(result.stdout).data as T;
  };
  try {
    const parent = api<Session>('session.get', parentID);
    if (parent.id !== parentID || !parent.model?.id || !parent.model.providerID)
      throw new Error('Parent identity or model absent');
    const messages = api<Message[]>('session.message.list', parentID);
    const dispatches = messages
      .flatMap((message) => message.content ?? [])
      .filter(
        (part) =>
          part.type === 'tool' && part.name === 'subagent' && part.state?.status === 'completed',
      );
    if (!dispatches.length) throw new Error('No native subagent dispatch observed');
    const children = dispatches.map((dispatch) => {
      const id = dispatch.state?.metadata?.sessionID;
      if (
        !id ||
        !/^ses_[A-Za-z0-9]+$/.test(id) ||
        !dispatch.state?.input?.agent ||
        dispatch.state.input.model !== undefined
      )
        throw new Error('Dispatch identity absent or model overridden');
      const child = api<Session>('session.get', id);
      if (
        child.id !== id ||
        child.parentID !== parentID ||
        child.agent !== dispatch.state.input.agent ||
        child.model?.id !== parent.model!.id ||
        child.model?.providerID !== parent.model!.providerID
      )
        throw new Error('Child ownership, agent or inherited model mismatch');
      const replies = api<Message[]>('session.message.list', id);
      const last = replies.find((message) => message.type === 'assistant');
      if (
        !last?.time?.completed ||
        last.error ||
        !last.content?.some((part) => part.type === 'text' && part.text?.trim()) ||
        last.content.some((part) => part.type === 'tool') ||
        !child.time?.idle ||
        child.time.idle < (child.time.busy ?? 0) ||
        child.time.idle < last.time.completed
      )
        throw new Error('Child has no completed final reply');
      return {
        sessionID: id,
        agent: child.agent,
        completedAt: new Date(last.time.completed).toISOString(),
      };
    });
    return {
      qualified: true,
      scope,
      reason: 'Native child replies and inherited provider/model verified',
      parentID,
      model: parent.model,
      children,
    };
  } catch (error) {
    return {
      qualified: false,
      scope,
      reason: error instanceof Error ? error.message : 'Native history unavailable',
    };
  }
}

export function surfaceQualification(status: string) {
  return {
    level: status === 'PASS' ? 'declared' : 'unverified',
    qualified: false,
    scope:
      'Installation/configuration only; host model and tools need separate observed operations',
  };
}
export { assessBinding };
/** Chat connectivity is independent of SDD delegation and tool qualification. */
export function assessChatProbe(status: number | null, stdout: string) {
  const scope = 'Explicit executable/model chat only; excludes SDD and tools';
  try {
    const events = stdout
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line));
    const text = events
      .filter((e) => e.type === 'text')
      .map((e) => e.part?.text ?? '')
      .join('');
    const qualified =
      status === 0 &&
      text.trim() === 'GV_CHAT_OK' &&
      events.some((e) => e.type === 'step_finish' && e.part?.reason === 'stop') &&
      !events.some((e) => e.type === 'error' || e.type === 'tool_use');
    return { qualified, scope };
  } catch {
    return { qualified: false, scope };
  }
}
export function assessModelProbe(
  status: number | null,
  stdout: string,
  stderr: string,
  errorCode?: string,
) {
  const scope =
    'PIN requirements fixture only; not certification of other SDD agents or tool access';
  for (const line of stdout.split(/\r?\n/)) {
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      continue;
    }
    if (event.type === 'error' && event.error?.type === 'provider.free-limit') {
      return {
        qualified: false,
        scope,
        reason:
          event.error.status === 429
            ? 'Selected session request denied (free usage limit; HTTP 429)'
            : 'Selected session request denied (free usage limit)',
      };
    }
  }
  // A provider refusal can precede a CLI hang. Keep the known cause even when
  // the subprocess later times out; never persist arbitrary provider log bytes.
  if (/FreeTierError|Free usage limit reached|statusCode.{0,8}403/i.test(`${stdout}\n${stderr}`)) {
    return {
      qualified: false,
      scope,
      reason: 'Provider denied request (free usage limit / HTTP 403)',
    };
  }
  if (errorCode === 'ETIMEDOUT') {
    return { qualified: false, scope, reason: 'OpenCode fixture timed out' };
  }
  if (status !== 0 || /falling back|not a primary agent/i.test(stderr)) {
    return { qualified: false, scope, reason: 'Command failed or substituted another agent' };
  }
  try {
    const events = stdout
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line));
    if (events.some((event) => event.type === 'error')) throw new Error('error event');
    if (!events.some((event) => event.type === 'step_finish' && event.part?.reason === 'stop'))
      throw new Error('completion absent');
    const tasks = events.filter(
      (event) => event.type === 'tool_use' && event.part?.tool === 'task',
    );
    if (tasks.some((event) => event.part.state?.status !== 'completed'))
      throw new Error('task failed');
    const matching = tasks.filter(
      (event) => event.part.state?.input?.subagent_type === 'sdd-explore',
    );
    if (matching.length !== 1) throw new Error('expected subagent not observed exactly once');
    const text = matching[0].part.state.output ?? '';
    const marker = 'GV_SDD_PROBE';
    if (!text.includes(marker)) throw new Error('marker absent');
    const answer = JSON.parse(
      text
        .slice(text.indexOf(marker) + marker.length)
        .replace(/<\/task_result>\s*$/, '')
        .trim(),
    );
    if (
      !Array.isArray(answer.requirements) ||
      !Array.isArray(answer.acceptance) ||
      !Array.isArray(answer.unresolvedQuestions)
    )
      throw new Error('shape');
    if (
      !answer.requirements.length ||
      answer.acceptance.length < 2 ||
      !/third|tercer|3/.test(answer.acceptance.join(' ').toLowerCase()) ||
      !/60/.test(answer.acceptance.join(' '))
    )
      throw new Error('cases missing');
    return {
      qualified: true,
      scope,
      reason:
        'Observed fixture response passed structural acceptance checks; human semantic review remains separate',
    };
  } catch {
    return { qualified: false, scope, reason: 'No accepted structured fixture output' };
  }
}

async function main(): Promise<void> {
  const labId = activeId(process.argv.slice(2));
  const root = process.cwd();
  const dir = join(root, '.runtime/client-qualification');
  mkdirSync(dir, { recursive: true });
  const readJson = (path: string): unknown => {
    try {
      return JSON.parse(readFileSync(path, 'utf8'));
    } catch {
      return null;
    }
  };
  const executable = process.env.GV_OPENCODE_BIN || 'opencode';
  const chatRequested = process.argv.includes('--probe-opencode-chat');
  const modelArg = process.argv.indexOf('--probe-model');
  const chatModel = modelArg < 0 ? undefined : process.argv[modelArg + 1];
  if (chatRequested && (!chatModel || chatModel.startsWith('--')))
    throw new Error('--probe-opencode-chat requires an explicit --probe-model provider/model');
  const versionResult = runSync(executable, ['--version'], { timeout: 5000 });
  const version = versionResult.status === 0 ? versionResult.stdout.trim() : 'unavailable';
  const v2 = /^opencode v2\./.test(version);
  const parentArg = process.argv.indexOf('--opencode-session');
  const parentID = parentArg < 0 ? undefined : process.argv[parentArg + 1];
  if (parentArg >= 0 && (!parentID || !/^ses_[A-Za-z0-9]+$/.test(parentID)))
    throw new Error('--opencode-session requires an actual parent session ID');
  if (parentID && !v2) throw new Error('Native delegation readback requires OpenCode v2');
  if (v2 && process.argv.includes('--probe-opencode'))
    throw new Error(
      'OpenCode v2 uses asynchronous subagent, not the v1 task fixture. Use --observe --opencode-session <actual-parent-id> for read-only native evidence; no model request is needed.',
    );
  const sourceFiles = ['opencode.json', '.opencode/agents/sdd-explore.md']
    .map((path) => join(root, path))
    .concat([
      join(homedir(), '.config/opencode/opencode.json'),
      join(homedir(), '.local/share/opencode/auth.json'),
      fileURLToPath(import.meta.url),
      fileURLToPath(new URL('./client-runtime-evidence.ts', import.meta.url)),
    ]);
  const fingerprint = createHash('sha256')
    .update(executable)
    .update(version)
    .update(chatModel ?? '');
  for (const path of sourceFiles)
    fingerprint.update(path).update(existsSync(path) ? readFileSync(path) : 'missing');
  const configFingerprint = fingerprint.digest('hex'); // Hash only; never emit credentials or config bytes.
  const cached = freshProbe(readJson(join(dir, 'opencode-probe.json')), configFingerprint);
  const probeLocal = process.argv.includes('--probe-local');
  const clients = auditTools().map((row) => ({
    tool: row.tool,
    configuration: row.status,
    ...surfaceQualification(row.status),
    ...(probeLocal || (labId && activeClients.has(row.tool))
      ? { local: probeLocalClient(row.tool) }
      : {}),
  }));
  const hostArg = process.argv.indexOf('--host-session');
  const explicitHostId = hostArg < 0 ? undefined : process.argv[hostArg + 1];
  if (hostArg >= 0 && (!explicitHostId || explicitHostId.startsWith('--')))
    throw new Error('--host-session requires the actual identity supplied by the host');
  const hostId = explicitHostId || process.env.CODEX_SESSION_ID || process.env.CODEX_THREAD_ID;
  // Only consume an authoritative host value. Never create/register a session here.
  const binding = hostId
    ? runSync('engram', ['hook', 'codex-resolve'], {
        input: JSON.stringify({ session_id: hostId, cwd: root }),
        env: { ENGRAM_HOOK_OUTPUT: 'json' },
        timeout: 5000,
      })
    : null;
  const identityConfirmed = binding ? assessBinding(binding.status, binding.stdout, hostId) : null;
  // A cached v1 task fixture is not evidence about native v2 delegation.
  let probe: ProbeRecord['result'] | null = v2 ? null : (cached?.result ?? null);
  let probeRecordedAt = v2 ? null : (cached?.recordedAt ?? null);
  const delegation = parentID ? readV2Delegation(executable, parentID) : null;
  let chat = null;
  if (chatRequested) {
    const chatDir = mkdtempSync(join(tmpdir(), 'gv-chat-qualification-'));
    const result = runSync(
      executable,
      [
        'run',
        '--archived',
        '--model',
        chatModel!,
        '--format',
        'json',
        'Read-only connectivity test. Do not use tools, access files or execute commands. Reply exactly GV_CHAT_OK.',
      ],
      { cwd: chatDir, timeout: 35000, maxBuffer: 1024 * 1024 },
    );
    chat = {
      ...assessChatProbe(result.status, result.stdout),
      model: chatModel,
      recordedAt: new Date().toISOString(),
      exit: result.status,
    };
  }
  if (process.argv.includes('--probe-opencode')) {
    const dir = mkdtempSync(join(tmpdir(), 'gv-sdd-qualification-'));
    const sessionConfig = writeSessionConfig(root, join(dir, 'session-opencode.json'));
    const template =
      'Read-only qualification. No tools or files. Requirement: lock after 3 wrong PINs, unlock after 60 seconds. Return GV_SDD_PROBE followed by JSON with requirements, acceptance (third-failure and time-boundary cases), unresolvedQuestions. No implementation.';
    // Official command contract invokes subagents natively. --agent would substitute a primary.
    const result = runSync(
      executable,
      [
        'run',
        '--command',
        'gv-sdd-qualification',
        '--format',
        'json',
        '--print-logs',
        '--log-level',
        'ERROR',
        '--dir',
        dir,
        'PIN fixture',
      ],
      {
        timeout: 45000,
        maxBuffer: 1024 * 1024,
        env: {
          OPENCODE_CONFIG: sessionConfig,
          OPENCODE_CONFIG_CONTENT: JSON.stringify({
            permission: { '*': 'deny', task: { '*': 'deny', 'sdd-explore': 'allow' } },
            command: {
              'gv-sdd-qualification': { agent: 'sdd-explore', subtask: true, template },
            },
          }),
        },
      },
    );
    const errorCode = (result.error as NodeJS.ErrnoException | null)?.code;
    probe = assessModelProbe(result.status, result.stdout, result.stderr, errorCode);
    writeFileSync(
      join(dir, 'probe-result.json'),
      JSON.stringify({ status: result.status, result: probe }, null, 2),
    );
    probeRecordedAt = new Date().toISOString();
    // Failed probes are also evidence. Default observation never retries LLM calls.
    writeFileSync(
      join(root, '.runtime/client-qualification/opencode-probe.json'),
      JSON.stringify(
        {
          fingerprint: configFingerprint,
          recordedAt: probeRecordedAt,
          result: probe,
        },
        null,
        2,
      ),
    );
  }
  const smokePath = fileURLToPath(new URL('./engram-mcp-smoke.ts', import.meta.url));
  let smoke = runNpxTsxSync(smokePath, [], { cwd: root, timeout: 10000 });
  let memoryProbeAttempts = 1;
  if ((smoke.error as NodeJS.ErrnoException | null)?.code === 'ETIMEDOUT') {
    // Una sola repetición de lectura, con margen para carga. Nunca un PASS sintético.
    smoke = runNpxTsxSync(smokePath, [], { cwd: root, timeout: 30000 });
    memoryProbeAttempts++;
  }
  const memoryTransport = {
    ...memoryTransportObservation(
      smoke.status,
      smoke.stdout,
      (smoke.error as NodeJS.ErrnoException | null)?.code,
    ),
    attempts: memoryProbeAttempts,
  };
  const active = labId ? await verifySurfaces(labId) : undefined;
  const report = {
    ...(active ? { active } : {}),
    generatedAt: new Date().toISOString(),
    clients,
    ...(process.argv.includes('--observe') ? { passive: passiveClientEvidence(root) } : {}),
    codex: {
      ...bindingObservation(identityConfirmed),
      identitySource: explicitHostId ? 'explicit' : hostId ? 'environment' : 'unavailable',
      automaticBindingConfirmed: !explicitHostId && identityConfirmed === true,
      resolverExit: binding?.status ?? null,
    },
    opencodeVersion: version,
    opencodeExecutable: executable,
    opencodeChat: chat,
    opencodeDelegation: delegation,
    opencodeFixtureRoute: v2
      ? 'Native subagent history readback; v1 task fixture does not apply'
      : 'Selected CLI only; does not certify other IDE executables or provider routes',
    opencodeFixture: probe,
    probeRecordedAt,
    configFingerprint,
    memoryTransport,
    ...(process.argv.includes('--probe-ollama-local')
      ? { ollamaLocal: await (await import('./ollama-local-proof.js')).probeOllamaReadback() }
      : {}),
    ...(process.argv.includes('--probe-antigravity-local')
      ? { antigravityLocal: await (await import('./antigravity-local.js')).probeAntigravityLocal() }
      : {}),
    ...(process.argv.includes('--probe-engram')
      ? { hostEngram: await (await import('./host-engram-probe.js')).probeHostEngram(root) }
      : {}),
    mcpInventory: inventoryCoverage(
      readJson(join(root, '.runtime/mcp-inventory/mcp-inventory-latest.json')),
    ),
    status: 'partial',
    qualificationComplete: false,
  };
  const path = join(dir, `qualification-${Date.now()}.json`);
  writeFileSync(path, JSON.stringify(report, null, 2), { flag: 'wx' });
  writeFileSync(join(dir, 'latest.json'), JSON.stringify(report, null, 2));
  const nexus = join(root, '.runtime/gentle-vanguard.db');
  let telemetryRecorded = false;
  if (existsSync(nexus)) {
    const connection = new Database(nexus, { fileMustExist: true, timeout: 3000 });
    try {
      new EventRepo(connection).insertEvent(
        'gentle-vanguard',
        'integration.client_qualification',
        report,
      );
      telemetryRecorded = true;
    } finally {
      connection.close();
    }
  }
  console.log(JSON.stringify({ ...report, report: path, telemetryRecorded }, null, 2));
  // An unqualified host must not become a green task gate.
  process.exitCode =
    active && !active.allLabChecksPassed
      ? 1
      : qualificationExit({
          complete: report.qualificationComplete,
          observe: process.argv.includes('--observe'),
          collected: true,
        });
}
if (
  ['client-qualification.ts', 'client-qualification.js'].includes(
    process.argv[1]?.split(/[\\/]/).pop() ?? '',
  )
)
  void main();
