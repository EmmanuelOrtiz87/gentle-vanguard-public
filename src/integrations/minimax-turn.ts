/** Offline check for one synthetic MiniMax Code exec --output-format stream-json turn.
 * No client launch, account access, tool invocation or transcript persistence.
 */
import { pathToFileURL } from 'node:url';
import { z } from 'zod';

const identity = z.object({
  schemaVersion: z.literal(1),
  runId: z.string().trim().min(1),
  sessionId: z.string().trim().min(1),
  turnId: z.string().trim().min(1),
});
const event = identity.extend({
  sequence: z.number().int().positive(),
  type: z.string(),
  item: z
    .object({
      id: z.string().min(1),
      type: z.enum(['agent_message', 'reasoning']),
      content: z.string().optional(),
    })
    .optional(),
  result: identity
    .extend({
      type: z.literal('exec.result'),
      status: z.literal('succeeded'),
      output: z.string(),
      error: z.never().optional(),
      modelReplacement: z.never().optional(),
    })
    .optional(),
});
const maxBytes = 2 * 1024 * 1024;
const failed = { status: 'INCONCLUSIVE' } as const;

export function checkMiniMaxTurn(input: string, expected: string) {
  if (!/^\d{1,12}$/.test(expected) || Buffer.byteLength(input) > maxBytes) return failed;
  try {
    const rows = input
      .trim()
      .split(/\r?\n/)
      .map((line) => event.parse(JSON.parse(line)));
    const start = rows[0],
      end = rows.at(-1);
    if (
      !start ||
      start.type !== 'session.started' ||
      rows[1]?.type !== 'turn.started' ||
      rows.at(-2)?.type !== 'turn.completed' ||
      end?.type !== 'exec.completed' ||
      !end.result
    )
      return failed;
    const same = (row: z.infer<typeof identity>) =>
      row.runId === start.runId && row.turnId === start.turnId && row.sessionId === start.sessionId;
    if (
      !same(end.result) ||
      rows.some(
        (r, i) =>
          !same(r) ||
          r.sequence !== i + 1 ||
          Boolean(r.result) !== (r === end) ||
          Boolean(r.item) !== r.type.startsWith('item.'),
      )
    )
      return failed;
    const open = new Map<string, string>(),
      finished = new Set<string>();
    let answer: string | undefined;
    for (const { type, item } of rows.slice(2, -2)) {
      if (!item || finished.has(item.id)) return failed;
      if (type === 'item.started') {
        if (open.has(item.id)) return failed;
        open.set(item.id, item.type);
      } else if (type === 'item.updated') {
        if (open.get(item.id) !== item.type) return failed;
      } else if (type === 'item.completed') {
        // The client can send completed items without a streaming delta.
        if (open.has(item.id) && open.get(item.id) !== item.type) return failed;
        open.delete(item.id);
        finished.add(item.id);
        if (item.type === 'agent_message') {
          if (answer !== undefined || !item.content?.trim()) return failed;
          answer = item.content.trim();
        }
      } else return failed;
    }
    if (open.size || !answer || end.result.output.trim() !== answer) return failed;
    return { status: answer === expected ? 'MATCH' : 'MISMATCH' };
  } catch {
    // Schema errors may include private values. Emit only the verdict.
    return failed;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of process.stdin) {
    bytes += chunk.length;
    if (bytes > maxBytes) break;
    chunks.push(chunk);
  }
  const report =
    bytes > maxBytes || process.argv.length !== 3
      ? failed
      : checkMiniMaxTurn(Buffer.concat(chunks).toString('utf8'), process.argv[2]!);
  console.log(JSON.stringify(report));
  process.exitCode = report.status === 'MATCH' ? 0 : report.status === 'MISMATCH' ? 1 : 2;
}
