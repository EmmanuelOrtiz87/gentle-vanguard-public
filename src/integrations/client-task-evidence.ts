import { compareAnswer, type prepareLab } from './client-lab.js';
import type { RunSyncResult } from '../core/run-command.js';
type Row = ReturnType<typeof prepareLab>['challenges'][number];

export function miniPrompt(id: number) {
  return (
    'Prueba aislada GV-LAB-8. Usá solo la skill engram-memory para obtener el nombre de la base de telemetría y una lectura del MCP Engram mem_get_observation id ' +
    id +
    ', proyecto gentle-vanguard. Respondé solo con el nombre y el valor de la línea minimax separados por un espacio. Sin terminal, archivos de proyecto, escrituras, búsquedas ni delegación.'
  );
}

/** User-supplied accessible text from a single expanded task, never a signed event. */
export function desktopEvidence(row: Row, id: number, documentText: string) {
  const lines = documentText.split(/\r?\n/).map((s) => s.trim());
  const prompt = lines.indexOf(miniPrompt(id));
  const order = [
    /^Processed \d+s$/,
    /^Used plugin tools 1 times, Read 1 skills, Thought \d+ time\(s\)$/,
    /^Read skill engram-memory$/,
    /^Used Engram \/ Mem get observation$/,
    /^Nexus [a-f0-9]{16}$/,
  ];
  let cursor = prompt;
  let valid =
    row.host === 'minimax' &&
    prompt >= 0 &&
    lines.filter((l) => l.includes('Prueba aislada GV-LAB-8')).length === 1;
  for (const re of order) {
    const index = lines.findIndex((l) => re.test(l));
    valid = valid && index > cursor && lines.filter((l) => re.test(l)).length === 1;
    cursor = index;
  }
  const answer = compareAnswer(row, lines[cursor] ?? '');
  return {
    surface: 'minimax-desktop',
    source: 'supplied-ui-text',
    ...answer,
    complete: valid,
    matched: valid && answer.skill && answer.mcp,
    automaticLaunch: false,
  };
}

export function cliEvidence(row: Row, id: number, child: RunSyncResult) {
  const surface = row.host + '-cli';
  const failed = (reason: string) => ({ surface, verified: false, reason });
  if (!['codex', 'copilot'].includes(row.host) || child.status !== 0 || child.error || child.signal)
    return failed('process');
  try {
    const events = child.stdout
      .trim()
      .split(/\r?\n/)
      .map((l) => JSON.parse(l));
    let reportedModel: string | undefined;
    let skill = false,
      mcp = false,
      answer = '';
    if (row.host === 'codex') {
      if (
        events[0].type !== 'thread.started' ||
        !events[0].thread_id ||
        events[1].type !== 'turn.started' ||
        events.at(-1).type !== 'turn.completed'
      )
        return failed('thread');
      let pending = '';
      for (const e of events.slice(2, -1)) {
        if (e.thread_id !== undefined && e.thread_id !== events[0].thread_id)
          return failed('thread');
        const x = e.item;
        if (e.type === 'item.completed' && x.type === 'agent_message') {
          answer = x.text;
          continue;
        }
        if (
          x.type !== 'mcp_tool_call' ||
          x.tool !== 'mem_get_observation' ||
          x.server !== 'engramlab' ||
          x.arguments?.id !== id ||
          (x.arguments.project !== undefined && x.arguments.project !== 'gentle-vanguard') ||
          !x.id ||
          mcp
        )
          return failed('unexpected-event');
        if (e.type === 'item.started' && !pending) {
          pending = x.id;
          continue;
        }
        if (
          e.type !== 'item.completed' ||
          pending !== x.id ||
          x.error ||
          !x.result ||
          x.result.isError === true ||
          x.status !== 'completed'
        )
          return failed('mcp');
        mcp = true;
        answer = '';
      }
      // Codex expands the explicit skill mention before the turn. Only the isolated skill contains the nonce.
      skill = compareAnswer(row, answer).skill;
    } else {
      const end = events.at(-1);
      if (end.type !== 'result' || end.exitCode !== 0 || !end.sessionId) return failed('session');
      const pending = new Map<string, string>();
      const seen = new Set<string>();
      for (const e of events.slice(0, -1)) {
        const x = e.data;
        if (
          e.type === 'result' ||
          e.type === 'session.error' ||
          (e.sessionId && e.sessionId !== end.sessionId) ||
          (x?.sessionId && x.sessionId !== end.sessionId)
        )
          return failed('session');
        if (e.type === 'tool.execution_start') {
          if (!x.toolCallId || seen.has(x.toolCallId) || seen.size >= 2) return failed('duplicate');
          seen.add(x.toolCallId);
          const name = x.toolName;
          if (name === 'skill' && x.arguments?.skill === 'gv-lab')
            pending.set(x.toolCallId, 'skill');
          else if (
            name === 'engramlab-mem_get_observation' &&
            x.arguments?.id === id &&
            (x.arguments.project === undefined || x.arguments.project === 'gentle-vanguard')
          )
            pending.set(x.toolCallId, 'mcp');
          else return failed('unexpected-tool');
        }
        if (e.type === 'tool.execution_complete') {
          const name = pending.get(x.toolCallId);
          if (!name || x.success !== true) return failed('tool');
          pending.delete(x.toolCallId);
          if (name === 'skill') skill = true;
          else mcp = true;
          answer = '';
        }
        if (e.type === 'assistant.message' && skill && mcp) {
          answer = x.content;
          reportedModel =
            typeof x.model === 'string' && /^[a-zA-Z0-9._:/-]{1,80}$/.test(x.model)
              ? x.model
              : undefined;
        }
      }
      if (pending.size) return failed('incomplete');
    }
    const comparison = compareAnswer(row, answer);
    return {
      surface,
      skill,
      mcp,
      ...(reportedModel ? { reportedModel } : {}),
      skillSource: row.host === 'codex' ? 'isolated-nonce' : 'event',
      answer: comparison,
      verified: skill && mcp && comparison.skill && comparison.mcp,
    };
  } catch {
    return failed('invalid-events');
  }
}
