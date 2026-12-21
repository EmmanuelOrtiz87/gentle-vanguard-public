/** Codex UI only. The shared daemon retains ownership of automatic actions. */
import { closeSync, fstatSync, mkdirSync, openSync, readSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  codexThread,
  getTokenSnapshot,
  levelFor,
  TOKEN_GUARD_CONFIG,
} from './token-spike-guard.js';

interface Hook {
  session_id?: string;
  transcript_path?: string | null;
  hook_event_name?: string;
}

// The transcript is optional and its format can change. Never copy chat content into state.
function lastContext(path: string | null | undefined, id: string): string {
  if (!path || !basename(path).endsWith('-' + id + '.jsonl')) return 'sin dato';
  try {
    const fd = openSync(path, 'r');
    try {
      const size = fstatSync(fd).size;
      const tail = Buffer.alloc(Math.min(128 * 1024, size));
      const bytes = readSync(fd, tail, 0, tail.length, size - tail.length);
      for (const line of tail.toString('utf8', 0, bytes).split('\n').reverse()) {
        if (!line.startsWith('{') || !line.includes('"token_count"')) continue;
        const event = JSON.parse(line);
        if (event.type !== 'event_msg' || event.payload?.type !== 'token_count') continue;
        const info = event.payload.info;
        const input = info?.last_token_usage?.input_tokens;
        const window = info?.model_context_window;
        if (Number.isSafeInteger(input) && input >= 0 && Number.isSafeInteger(window) && window > 0)
          return input.toLocaleString('es-AR') + ' de ' + window.toLocaleString('es-AR');
      }
    } finally {
      closeSync(fd);
    }
  } catch {
    // Incomplete or rotated transcript. The measured Nexus total remains valid.
  }
  return 'sin dato';
}

export async function codexNotice(hook: Hook, root: string, env = process.env) {
  const id = hook.session_id;
  if (!id || typeof id !== 'string' || codexThread({ CODEX_THREAD_ID: id }) !== id) return;
  if (hook.hook_event_name !== 'PostToolUse' && hook.hook_event_name !== 'UserPromptSubmit') return;
  if (codexThread(env) && codexThread(env) !== id) return;
  const dir = join(root, '.runtime', 'token-threads');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, id), '');
  const { metrics } = await getTokenSnapshot(root, id);
  const level = levelFor(metrics.total);
  if (!level || !TOKEN_GUARD_CONFIG.actions[level].notify) return;

  const context = lastContext(hook.transcript_path, id);
  const message = [
    `Consumo de este hilo · ${level} · ${metrics.total.toLocaleString('es-AR')} tokens acumulados.`,
    `Entrada en caché incluida · ${metrics.cacheRead?.toLocaleString('es-AR')}.`,
    `Última entrada y ventana de contexto · ${context}.`,
    'Importe facturado no disponible.',
    metrics.total >= TOKEN_GUARD_CONFIG.thresholds.warning3M
      ? 'Guardá un resumen y considerá continuar en otro hilo.'
      : 'Considerá guardar el avance.',
  ].join(' ');
  // Atomic across concurrent hook invocations, including a restart of the monitor.
  try {
    writeFileSync(join(dir, id + '.' + level), '', { flag: 'wx' });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return;
    throw error;
  }
  return { systemMessage: message };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  try {
    let data = '';
    process.stdin.setEncoding('utf8');
    for await (const chunk of process.stdin) data += chunk;
    const notice = await codexNotice(JSON.parse(data), root);
    if (notice) process.stdout.write(JSON.stringify(notice));
  } catch {
    process.stderr.write(
      'No se pudo consultar el consumo de este hilo. Se reintentará en el próximo evento.\n',
    );
  }
}
