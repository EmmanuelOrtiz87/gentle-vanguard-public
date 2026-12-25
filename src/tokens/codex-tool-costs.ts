import { createHash } from 'node:crypto';

interface Item {
  type?: string;
  name?: string;
  call_id?: string;
  input?: unknown;
  arguments?: unknown;
  output?: unknown;
}

function digest(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

// Only fixed labels leave the process. Polling and identical reads can be legitimate.
export function classifyToolHint(name: string, input: string) {
  if (name === 'wait' || name === 'write_stdin') return 'poll';
  if (name === 'exec' || name === 'exec_command') {
    if (input.includes('write_stdin')) return 'execWithPoll';
    if (
      (input.includes('output-compression.ts') || input.includes('optimize:output')) &&
      /--(?:lines|locate)\b/.test(input)
    )
      return 'execWithExcerpt';
    if (/\b(?:Get-Content|Select-String|rg)\b/i.test(input)) return 'execWithRead';
    if (/\b(?:npm run|--test|typecheck|eslint)\b/.test(input)) return 'execWithCheck';
    return 'execOther';
  }
  return name.startsWith('mcp__') ? 'mcp' : 'other';
}

function bucket() {
  return {
    calls: 0,
    repeatedInputs: 0,
    textResults: 0,
    textBytes: 0,
    maxBytes: 0,
    identicalResults: 0,
    identicalBytes: 0,
  };
}

// A matching shape strengthens a hint but cannot prove which nested command ran.
function looksLikeExcerpt(text: string) {
  return /^(?:[1-9]\d*:|--lines [1-9]\d*|0 matches\s*$|\{"(?:lines|hits)":\[)/m.test(text);
}

// Keep test runs and edits visible in the broad hints, outside the usage sample.
export function boundedOptions(input: string) {
  if (/\bapply_patch\b|--test\b|\bnpm (?:run )?test\b/.test(input)) return;
  const recover = /--recover\b/.test(input);
  const show = /--locate\b/.test(input) && (recover || /--show\b/.test(input));
  if (!show && !/--lines\b/.test(input)) return;
  return {
    recover,
    show,
    around: show && (recover || /--around(?:=|\s+)\d+\b/.test(input)),
    budget: recover || /--source-bytes(?:=|\s+)[1-9]\d*\b/.test(input),
  };
}

export function hasRecoveryPage(output: unknown) {
  const chunks = Array.isArray(output) ? output.map((p) => p?.text) : [output];
  return chunks.some(
    (c) =>
      typeof c === 'string' &&
      /^(?:GV-read\/1\r?\n[1-9]\d*:|\{"lines":\["[1-9]\d*:.*,"recovery":"GV-read\/1"\}\r?$)/m.test(
        c,
      ),
  );
}

export function hasSourceLines(output: unknown) {
  const chunks = Array.isArray(output) ? output.map((p) => p?.text) : [output];
  return chunks.some((c) => typeof c === 'string' && /^(?:\{"lines":\[")?[1-9]\d*:/m.test(c));
}

export function toolCosts(trackAdoption = false) {
  const readers = new Set<string>(),
    matched = new Set<string>();
  const showSessions = new Set<string>();
  const bounded = { show: new Set<string>(), around: new Set<string>(), budget: new Set<string>() };
  const outputs = { show: 0, around: 0, budget: 0 };
  let matchingOutputs = 0,
    showHints = 0,
    showMatchingOutputs = 0;
  const groups = new Map<string, ReturnType<typeof bucket>>();
  const inputs = new Set<string>(),
    results = new Set<string>();
  const calls = new Map<
    string,
    {
      row: ReturnType<typeof bucket>;
      key?: string;
      done: boolean;
      show: boolean;
      options?: ReturnType<typeof boundedOptions>;
    }
  >();
  let unassigned = 0;
  return {
    record(session: string, turn: string | undefined, p: Item) {
      if (typeof p.call_id !== 'string' || !p.call_id) return;
      const id = JSON.stringify([session, p.call_id]);
      if (p.type === 'function_call' || p.type === 'custom_tool_call') {
        const input = p.type === 'function_call' ? p.arguments : p.input;
        if (calls.has(id) || typeof p.name !== 'string' || typeof input !== 'string') return;
        const label = classifyToolHint(p.name, input);
        if (trackAdoption && (label === 'execWithRead' || label === 'execWithExcerpt'))
          readers.add(session);
        const row = groups.get(label) ?? bucket();
        groups.set(label, row);
        row.calls++;
        const key = turn ? digest([session, turn, p.type, p.name, input]) : undefined;
        if (!key) unassigned++;
        else {
          if (inputs.has(key)) row.repeatedInputs++;
          inputs.add(key);
        }
        const show =
          trackAdoption &&
          label === 'execWithExcerpt' &&
          /--locate\b/.test(input) &&
          /--show\b/.test(input);
        if (show) showHints++;
        const options =
          trackAdoption && label === 'execWithExcerpt' ? boundedOptions(input) : undefined;
        calls.set(id, { row, key, done: false, show, options });
        return;
      }
      if (p.type !== 'function_call_output' && p.type !== 'custom_tool_call_output') return;
      const call = calls.get(id);
      if (!call || call.done) return;
      call.done = true;
      const chunks =
        typeof p.output === 'string'
          ? [p.output]
          : Array.isArray(p.output)
            ? p.output.map((part) => part?.text)
            : [];
      if (!chunks.length || !chunks.every((c) => typeof c === 'string')) return;
      const bytes = chunks.reduce((n, s) => n + Buffer.byteLength(s), 0);
      const { row, key } = call;
      if (
        call.options &&
        (call.options.recover ? hasRecoveryPage(p.output) : hasSourceLines(p.output))
      ) {
        for (const option of ['show', 'around', 'budget'] as const) {
          if (!call.options[option]) continue;
          outputs[option]++;
          bounded[option].add(session);
        }
      }
      if (trackAdoption && row === groups.get('execWithExcerpt') && chunks.some(looksLikeExcerpt)) {
        matched.add(session);
        matchingOutputs++;
        if (call.show && chunks.some((c) => /^(?:[1-9]\d*:|\{"lines":\[|0 matches\s*$)/m.test(c))) {
          showMatchingOutputs++;
          showSessions.add(session);
        }
      }
      row.textResults++;
      row.textBytes += bytes;
      row.maxBytes = Math.max(row.maxBytes, bytes);
      if (!key) return;
      const match = digest([key, p.output]);
      if (results.has(match)) {
        row.identicalResults++;
        row.identicalBytes += bytes;
      }
      results.add(match);
    },
    adoption() {
      const excerpts = groups.get('execWithExcerpt')?.calls ?? 0;
      const readHints = excerpts + (groups.get('execWithRead')?.calls ?? 0);
      return {
        readHints,
        excerptHints: excerpts,
        excerptHintPct: readHints ? (100 * excerpts) / readHints : null,
        matchingOutputs,
        showHints,
        showMatchingOutputs,
        sessionsWithShowOutput: showSessions.size,
        boundedOutputs: outputs,
        boundedSessions: {
          show: bounded.show.size,
          around: bounded.around.size,
          budget: bounded.budget.size,
        },
        readerSessions: readers.size,
        sessionsWithMatchingOutput: matched.size,
      };
    },
    result() {
      return {
        unassigned,
        byHint: Object.fromEntries([...groups].sort((a, b) => b[1].textBytes - a[1].textBytes)),
      };
    },
  };
}
