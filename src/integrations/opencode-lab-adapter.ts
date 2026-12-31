/** Single-use translation for the synthetic lab only. Never dispatches tools. */
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { isDeepStrictEqual } from 'node:util';

export const model = 'qwen2.5-coder:7b';
export const observationTool = 'engramlab_mem_get_observation';

export type Protocol = 'v1' | 'v2' | 'v2-current';
function expected(id: number, protocol: Protocol = 'v1') {
  if (!Number.isSafeInteger(id) || id < 1) throw Error('Invalid observation');
  return [
    { name: 'skill', arguments: protocol === 'v1' ? { name: 'gv-lab' } : { id: 'gv-lab' } },
    {
      name: observationTool,
      arguments: protocol === 'v2-current' ? { id, include_history: false } : { id },
    },
  ];
}

export function matchPair(text: string, id: number, protocol: Protocol = 'v1') {
  const pair = expected(id, protocol);
  // Only canonical JSON with optional whitespace between tokens. Reject duplicate keys.
  const lines = text.trim().split(/\r?\n/);
  if (lines.length !== 2) return false;
  return lines.every((line, index) => {
    const canonical = JSON.stringify(pair[index]);
    if (line.replace(/[ \t]/g, '') !== canonical) return false;
    try {
      return isDeepStrictEqual(JSON.parse(line), pair[index]);
    } catch {
      return false;
    }
  });
}

type Completion = { content: string; tool_calls?: unknown };
type RequestBody = {
  model: string;
  messages: { role: string; content: unknown }[];
  tools?: { function: { name: string } }[];
};
async function ollama(query: RequestBody): Promise<Completion> {
  const response = await fetch('http://127.0.0.1:11434/v1/chat/completions', {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(75000),
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ...query, stream: false, stream_options: undefined }),
  });
  if (!response.ok) throw Error('Ollama unavailable');
  return (await response.json()).choices[0].message;
}

export async function openAdapter(id: number, prompt: string, complete = ollama, desktop = false) {
  let protocol: Protocol = desktop ? 'v2' : 'v1';
  const pair = expected(id, protocol);
  const path = '/' + randomUUID();
  const ids = new Map(pair.map((c) => [c.name, 'call_' + randomUUID()]));
  let diagnostic = 'no-request';
  let translated = false,
    requests = 0;
  const server = createServer(async (req, res) => {
    if (req.method !== 'POST' || req.url !== path + '/chat/completions' || ++requests > 5) {
      res.writeHead(403).end();
      return;
    }
    try {
      diagnostic = 'request-rejected';
      const chunks: Buffer[] = [];
      let bytes = 0;
      for await (const chunk of req) {
        bytes += chunk.length;
        if (bytes > 200000) throw Error('Request too large');
        chunks.push(chunk);
      }
      const q: RequestBody = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      const names = (q.tools ?? []).map((t) => t.function.name).sort();
      if (
        q.model !== model ||
        !Array.isArray(q.messages) ||
        (names.length && !isDeepStrictEqual(names, [observationTool, 'skill']))
      )
        throw Error('Unexpected request');
      const users = q.messages.filter((m) => m.role === 'user');
      // OpenCode 1.19.4 on Windows quotes a multi-word positional argument.
      const task =
        users.length === 1 &&
        (users[0].content === prompt || users[0].content === JSON.stringify(prompt));
      if (!task) throw Error('Unexpected task');
      const first = !translated && names.length === 2 && !q.messages.some((m) => m.role === 'tool');
      if (first) {
        q.messages.push({
          role: 'system',
          content:
            'Call the two tools in order: skill first, then Engram. Output one JSON object per line with keys "name" and "arguments". No other text. The skill takes a string ' +
            (desktop ? 'id' : 'name') +
            '. The observation takes an integer id. Do not include optional arguments. Use no XML wrappers.',
        });
      }
      if (translated && q.messages.filter((m) => m.role === 'tool').length === 2) {
        q.messages.push({
          role: 'system',
          content:
            'Use only the actual tool results. Copy the 16 hex digits from the skill, a single space, then the 16 hex digits immediately following opencode= in the observation. Ignore every other line. Return only those values without Markdown.',
        });
      }
      diagnostic = 'provider-error';
      const result = await complete(q);
      diagnostic = 'unsupported-completion';
      if (
        typeof result.content !== 'string' ||
        (result.tool_calls !== undefined && result.tool_calls !== null)
      )
        throw Error('Unsupported completion');
      diagnostic = !first
        ? 'missing-tool-context'
        : !result.content.trim()
          ? 'empty-output'
          : result.content.trim().split(/\r?\n/).length !== 2
            ? 'wrong-line-count'
            : 'pair-mismatch';
      let delta: unknown = { role: 'assistant', content: result.content },
        finish = 'stop';
      if (
        !translated &&
        names.length === 2 &&
        !q.messages.some((m) => m.role === 'tool') &&
        (matchPair(result.content, id, protocol) ||
          (desktop && matchPair(result.content, id, 'v2-current')))
      ) {
        if (desktop && matchPair(result.content, id, 'v2-current')) protocol = 'v2-current';
        translated = true;
        finish = 'tool_calls';
        delta = {
          role: 'assistant',
          tool_calls: expected(id, protocol).map(({ name, arguments: args }, index) => ({
            index,
            id: ids.get(name),
            type: 'function',
            function: { name, arguments: JSON.stringify(args) },
          })),
        };
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const header = {
        id: 'chatcmpl-' + randomUUID(),
        created: Math.floor(Date.now() / 1000),
        model,
        object: 'chat.completion.chunk',
      };
      for (const [part, reason] of [
        [delta, null],
        [{}, finish],
      ])
        res.write(
          'data: ' +
            JSON.stringify({
              ...header,
              choices: [{ index: 0, delta: part, finish_reason: reason }],
            }) +
            '\n\n',
        );
      res.end('data: [DONE]\n\n');
    } catch {
      res.writeHead(400).end('Invalid lab exchange');
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') {
    server.close();
    throw Error('Missing loopback port');
  }
  return {
    baseURL: 'http://127.0.0.1:' + address.port + path,
    translated: () => translated,
    diagnostic: () => (translated ? 'translated' : diagnostic),
    ids,
    protocol: () => protocol,
    close() {
      server.close();
      server.closeAllConnections();
    },
  };
}

export function labEvidence(
  stdout: string,
  status: number | null,
  id: number,
  ids: ReadonlyMap<string, string>,
  protocol: Protocol = 'v1',
) {
  if (status !== 0) throw Error('OpenCode failed');
  const calls = expected(id, protocol);
  let session = '',
    answer = '';
  for (const line of stdout.trim().split(/\r?\n/)) {
    const event = JSON.parse(line);
    if (!/^ses_[a-zA-Z0-9]+$/.test(event.sessionID) || (session && session !== event.sessionID))
      throw Error('Inconsistent session');
    session = event.sessionID;
    const p = event.part;
    if (event.type === 'tool_use') {
      const index = calls.findIndex(
        (c) => c.name === p.tool && isDeepStrictEqual(c.arguments, p.state.input),
      );
      if (
        index < 0 ||
        !ids.has(p.tool) ||
        (protocol === 'v1' ? p.callID : p.id) !== ids.get(p.tool) ||
        p.state.status !== 'completed' ||
        answer
      )
        throw Error('Invalid tool evidence');
      calls.splice(index, 1);
    } else if (event.type === 'text') {
      if (calls.length || answer || typeof p.text !== 'string') throw Error('Unexpected text');
      answer = p.text.trim();
    } else if (!['step_start', 'step_finish'].includes(event.type)) throw Error('Unexpected event');
  }
  if (calls.length || !/^[a-f0-9]{16} [a-f0-9]{16}$/.test(answer))
    throw Error('Incomplete evidence');
  return { session, answer };
}
