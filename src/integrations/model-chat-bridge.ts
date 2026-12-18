import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { run, runNpxTsx } from '../core/run-command.js';
import { modelConversationEnv } from '../ml/model-session-state.js';

type Host = Parameters<typeof modelConversationEnv>[0];
type Id = string | number;
type Fields = Record<string, unknown>;
function object(value: unknown): Fields {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Fields) : {};
}

function identity(value: unknown): string | undefined {
  return typeof value === 'string' && value && value === value.trim() && !value.includes('\0')
    ? value
    : undefined;
}

/** One binding per stdio connection. Only the upstream can confirm an identity. */
export class ChatBindings {
  private pending = new Map<Id, string | undefined>();
  private sessions = new Set<string>();

  constructor(private host: Host) {
    modelConversationEnv(host, 'validate');
  }

  request(message: Fields) {
    const { id, method, params } = message;
    if ((typeof id !== 'number' && typeof id !== 'string') || typeof method !== 'string') return;
    if (this.pending.has(id)) {
      this.pending.delete(id);
      return;
    }
    const create =
      this.host === 'codex'
        ? 'thread/start'
        : this.host === 'zcode'
          ? 'session/create'
          : 'session/new';
    if (method === create || (this.host === 'codex' && method === 'thread/resume')) {
      this.pending.set(id, undefined);
    } else if (
      create === 'session/new' &&
      (method === 'session/load' || method === 'session/resume')
    ) {
      const key = identity(object(params).sessionId);
      if (key) this.pending.set(id, key);
    }
  }

  response(message: Fields) {
    const { id, method, params } = message;
    if (typeof method === 'string') {
      // ACP terminals run in the editor. Bind only the environment of this request.
      if (method === 'terminal/create' && this.host !== 'codex' && this.host !== 'zcode') {
        const p = object(params);
        const key = identity(p.sessionId);
        if (!key || !this.sessions.has(key) || (p.env !== undefined && !Array.isArray(p.env)))
          return;
        const env = { ...modelConversationEnv(this.host, key), GV_MODEL_BRIDGE: '1' };
        const names = new Set(Object.keys(env));
        p.env = [
          ...(p.env ?? []).filter((v: unknown) => !names.has(String(object(v).name).toUpperCase())),
          ...Object.entries(env).map(([name, value]) => ({ name, value: value ?? '' })),
        ];
      }
      return;
    }
    if ((typeof id !== 'number' && typeof id !== 'string') || !this.pending.has(id)) return;
    const resumed = this.pending.get(id);
    this.pending.delete(id);
    if (
      'error' in message ||
      !message.result ||
      typeof message.result !== 'object' ||
      Array.isArray(message.result)
    )
      return;
    const result = object(message.result);
    const session = object(result.session);
    const key = identity(
      this.host === 'codex'
        ? object(result.thread).id
        : this.host === 'zcode'
          ? (session.sessionId ?? session.id)
          : (result.sessionId ?? resumed),
    );
    if (key && (!resumed || resumed === key)) this.sessions.add(key);
  }

  async selection(cwd: string, params: Fields) {
    const key = identity(params.sessionId);
    if (!key || !this.sessions.has(key)) throw Error('Conversación sin confirmar');
    const model = identity(params.model);
    if (params.model !== undefined && (!model || model.startsWith('-')))
      throw Error('Modelo inválido');
    const args = model ? ['--switch-model', model] : ['--get-current'];
    const child = runNpxTsx(resolve(import.meta.dirname, '../ml/model-fallback-runtime.ts'), args, {
      cwd,
      env: { ...modelConversationEnv(this.host, key), GV_MODEL_BRIDGE: '1' },
      timeout: 15000,
    });
    let output = '';
    child.stdout!.on('data', (chunk) => (output += chunk));
    child.stderr!.resume();
    if ((await once(child, 'close'))[0] !== 0) throw Error('Selector rechazado');
    return output.trim();
  }
}

async function bridge() {
  const [host, binary, ...args] = process.argv.slice(2);
  if (!binary) throw Error('Uso: model:bridge -- <cliente> <ejecutable> [argumentos]');
  const bindings = new ChatBindings(host as Host);
  const child = run(binary, args);
  const closed = once(child, 'close');
  child.stderr!.pipe(process.stderr);
  const input = createInterface({ input: process.stdin });
  const output = createInterface({ input: child.stdout! });
  const send = (value: unknown) => process.stdout.write(JSON.stringify(value) + '\n');
  input.on('line', (line) => {
    let msg: Fields;
    try {
      msg = object(JSON.parse(line));
    } catch {
      child.stdin!.write(line + '\n');
      return;
    }
    if (msg.method === 'gv/model') {
      const id = msg.id;
      if (typeof id !== 'string' && typeof id !== 'number') return;
      void bindings.selection(process.cwd(), object(msg.params)).then(
        (result) => send({ jsonrpc: '2.0', id, result }),
        () =>
          send({
            jsonrpc: '2.0',
            id,
            error: { code: -32602, message: 'Conversación o modelo inválido' },
          }),
      );
      return;
    }
    bindings.request(msg);
    child.stdin!.write(line + '\n');
  });
  output.on('line', (line) => {
    let msg: Fields;
    try {
      msg = object(JSON.parse(line));
    } catch {
      process.stdout.write(line + '\n');
      return;
    }
    bindings.response(msg);
    if (msg.method === 'terminal/create') send(msg);
    else process.stdout.write(line + '\n');
  });
  input.on('close', () => {
    child.stdin!.end();
    if (child.exitCode === null) child.kill();
  });
  child.stdin!.on('error', () => input.close());
  try {
    const [code] = await closed;
    process.exitCode = code ?? 1;
  } finally {
    input.close();
    process.stdin.pause();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await bridge();
