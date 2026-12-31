/** Local tools/list only. No daemon, tools/call, bridge cache or profile changes. */
import { isDeepStrictEqual } from 'node:util';
import { pathToFileURL } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { inspectCatalog, policyRefusal, resolveServer } from './mcp-call.js';

const servers = {
  'skill-server': 'scripts/mcp/skill-server.ts',
  lsp: 'src/mcp/mcp-lsp-server.ts',
  harness: 'src/mcp/harness-mcp-server.ts',
};
type Server = keyof typeof servers;
type Mode = 'fresh' | 'reuse';
type Capture = { pid: number; tools: unknown[]; listMs: number };
type Run = (count: number) => Promise<Capture[]>;

async function capture(name: Server, count: number) {
  const spec = resolveServer(name);
  if (
    !spec ||
    policyRefusal(name) ||
    spec.transport === 'http' ||
    spec.env ||
    spec.preflight ||
    spec.command !== 'node' ||
    !isDeepStrictEqual(spec.args, ['--import', 'tsx', servers[name]])
  )
    throw Error('Unsupported local configuration');
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: spec.args,
    stderr: 'ignore',
  });
  const client = new Client(
    { name: 'gv-mcp-catalog-pairs', version: '1.0.0' },
    { capabilities: {} },
  );
  const result: Capture[] = [];
  try {
    await client.connect(transport, { timeout: 15000 });
    const pid = transport.pid;
    if (!pid) throw Error('Missing PID');
    for (let i = 0; i < count; i++) {
      const start = performance.now();
      const tools: unknown[] = [];
      await inspectCatalog(
        (cursor) =>
          client.listTools(cursor === undefined ? undefined : { cursor }, { timeout: 15000 }),
        undefined,
        (d) => tools.push(d),
      );
      result.push({ pid, tools, listMs: performance.now() - start });
    }
    return result;
  } finally {
    await client.close();
  }
}

export async function measurePairs(run: Run) {
  let reference: unknown[] | undefined;
  const samples = [];
  for (let i = 0; i < 5; i++) {
    const order: Mode[] = i % 2 ? ['reuse', 'fresh'] : ['fresh', 'reuse'];
    for (const mode of order) {
      const start = performance.now();
      try {
        const reads = mode === 'fresh' ? [...(await run(1)), ...(await run(1))] : await run(2);
        const ms = performance.now() - start;
        if (reads.length !== 2 || (reads[0].pid === reads[1].pid) !== (mode === 'reuse'))
          throw Error('Process mismatch');
        const expected = reference ?? reads[0].tools;
        if (!expected.length || reads.some((r) => !isDeepStrictEqual(r.tools, expected)))
          throw Error('Catalog mismatch');
        reference = expected;
        samples.push({
          pair: i + 1,
          mode,
          ms,
          reads: reads.map(({ pid, listMs }) => ({ pid, listMs })),
        });
      } catch (error) {
        samples.push({
          pair: i + 1,
          mode,
          ms: performance.now() - start,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }
  const errors = samples.filter((s) => 'error' in s).length;
  const differences: number[] = [];
  if (!errors)
    for (let i = 0; i < 10; i += 2) {
      const [a, b] = samples.slice(i, i + 2);
      differences.push(a.mode === 'fresh' ? a.ms - b.ms : b.ms - a.ms);
    }
  const sorted = [...differences].sort((a, b) => a - b);
  return {
    tools: reference?.length ?? 0,
    samples,
    errors,
    deltaMs: errors ? null : { differences, min: sorted[0], median: sorted[2], max: sorted[4] },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  for (const name of Object.keys(servers) as Server[]) {
    const result = await measurePairs((count) => capture(name, count));
    console.log(JSON.stringify({ name, ...result }));
    if (result.errors) process.exitCode = 2;
  }
}
