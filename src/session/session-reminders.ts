import { pendingReview } from '../ops/upstream-drift-triage.js';
import { mkdirSync, readFileSync, writeFileSync, statSync, existsSync } from 'node:fs';
import {
  continuityPromptLimit,
  modelSessionScope,
  modelStatePath,
} from '../ml/model-session-state.js';
import { dirname, join, resolve } from 'node:path';

/** Elapsed time and processed prompts are signals, never a token estimate. */
export function longChatReminder(
  root: string,
  prompt: boolean,
  env = process.env,
  now = Date.now(),
) {
  const scope = modelSessionScope({ ...env });
  if (['nested', 'process', 'stack'].includes(scope.kind) || env.GV_MODEL_BRIDGE === '1') return;
  const dir = join(dirname(modelStatePath(root, { ...env })), 'continuity');
  const sent = join(dir, 'suggested');
  try {
    if (existsSync(sent)) return;
    mkdirSync(dir, { recursive: true });
    const start = join(dir, 'started');
    if (!existsSync(start)) writeFileSync(start, '', { flag: 'a' });
    const elapsed = now - statSync(start).mtimeMs;
    if (elapsed < 90 * 60_000) {
      if (!prompt) return;
      // Exclusive slots keep concurrent turns independent without storing text or IDs.
      for (let turn = 1; turn <= continuityPromptLimit; turn++) {
        const slot = join(dir, String(turn));
        if (existsSync(slot)) continue;
        try {
          writeFileSync(slot, '', { flag: 'wx' });
          if (turn < continuityPromptLimit) return;
          break;
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        }
      }
    }
    writeFileSync(sent, '', { flag: 'wx' });
    return 'Esta conversación ya es extensa. Conviene guardar decisiones, cambios y pendientes en Engram y continuar en un chat nuevo al terminar la tarea actual.';
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST')
      console.warn('[continuidad] No se pudo comprobar la duración del chat.');
  }
}

interface Reminder {
  id: string;
  from: string;
  through: string;
  timeZone: string;
  message: string;
  guide: string;
}

export function takeSessionReminders(root: string, now = new Date()): string[] {
  const reminders: Reminder[] = JSON.parse(
    readFileSync(join(root, 'config', 'session-reminders.json'), 'utf8'),
  );
  const pending = pendingReview(root);
  if (pending.remind) {
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const today = new Intl.DateTimeFormat('sv-SE', { timeZone }).format(now);
    reminders.push({
      id: 'upstream-review',
      from: today,
      through: today,
      timeZone,
      message: pending.reason,
      guide: 'config/upstream-watch.json',
    });
  }
  const delivered: string[] = [];
  for (const { id, from, through, timeZone, message, guide } of reminders) {
    if (!/^[a-z0-9-]+$/.test(id)) continue;
    const day = new Intl.DateTimeFormat('sv-SE', { timeZone }).format(now);
    if (day < from || day > through) continue;
    const state = join(root, '.runtime', 'session-reminders');
    mkdirSync(state, { recursive: true });
    try {
      // Exclusive creation ensures simultaneous session starts share one daily notice.
      writeFileSync(join(state, id + '-' + day), '', { flag: 'wx' });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') continue;
      throw error;
    }
    delivered.push(`${message}\nGuía: ${resolve(root, guide)}`);
  }
  return delivered;
}
