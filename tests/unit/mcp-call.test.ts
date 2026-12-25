/**
 * mcp-call.test.ts — el puente que usa los MCP a demanda sin precargarlos.
 *
 * Los tres invariantes que protects:
 *  1. el comando sale del registro canonico (el stack no inventa comandos);
 *  2. la politica manda: si dice `disabled-by-policy`, el puente se niega;
 *  3. la llamada queda registrada en un formato que el MISMO detector de
 *     invocaciones reconoce -> el uso desde el puente no es un cero falso.
 */
import { itPrivate } from './workspace-scope.js';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  policyRefusal,
  parseToolArgs,
  inspectCatalog,
  formatInputs,
  formatCatalog,
  callServer,
  canonicalToolArgs,
  listedNames,
  readCanonServers,
  readRegistryServers,
  recordCall,
  resolveServer,
} from '../../src/tools/mcp-call.js';
import { extractInvocations } from '../../src/tools/mcp-invocation-detector.js';

it('conserva nombres, orden y obligatoriedad en la vista compacta sin confundir separadores', () => {
  const fields = [
    { name: 'query', type: 'string', required: true },
    { name: 'limit', type: 'integer', required: false },
    { name: 'key?,', type: '?', required: true },
  ];
  assert.equal(
    formatInputs('demo', { name: 'find', fields }),
    'demo.find(query: string, limit?: integer, "key?,": ?)',
  );
  assert.equal(formatInputs('demo', { name: 'ping', fields: [] }), 'demo.ping()');
  assert.equal(formatCatalog('demo', ['a', 'b\nc']), 'demo (2)\na\n"b\\nc"');
  assert.equal(formatCatalog('demo', []), 'demo (0)');
});

it('acepta JSON con BOM por stdin y conserva el argumento directo sin leer stdin', () => {
  const input = '{"query":"sesión","options":{"limit":2}}';
  assert.deepEqual(
    parseToolArgs('-', () => '\uFEFF' + input + '\r\n'),
    JSON.parse(input),
  );
  assert.deepEqual(
    parseToolArgs(input, () => assert.fail('stdin')),
    JSON.parse(input),
  );
  for (const invalid of ['', 'null', 'false', '[]', '"texto"', '{']) {
    assert.throws(() => parseToolArgs('-', () => invalid));
  }
});

it('normaliza solo los alias observados de CodeGraph sin pisar valores explícitos', () => {
  const input = Object.freeze({ query: 'auditTools', limit: 3 });
  assert.deepEqual(canonicalToolArgs('codegraph', 'codegraph_context', input), {
    task: 'auditTools',
    limit: 3,
  });
  assert.deepEqual(canonicalToolArgs('codegraph', 'codegraph_callers', { name: 'auditTools' }), {
    symbol: 'auditTools',
  });
  for (const args of [
    { task: 'original', query: 'otro' },
    { task: '', query: 'otro' },
    { query: ' ' },
    { query: 1 },
  ]) {
    assert.equal(canonicalToolArgs('codegraph', 'codegraph_context', args), args);
  }
  assert.equal(canonicalToolArgs('codegraph', 'codegraph_search', input), input);
  assert.equal(canonicalToolArgs('otro', 'codegraph_context', input), input);
});

it('clasifica errores sin registrar el contenido del servidor', () => {
  const root = tempRoot();
  try {
    const log = join(root, 'calls.jsonl');
    for (const [message, kind] of [
      ['Error: task must be a non-empty string', 'invalid-task'],
      ['Error: symbol must be a non-empty string', 'invalid-symbol'],
      ['otro', 'tool-error'],
    ]) {
      recordCall(
        {
          server: 'codegraph',
          tool: 'mcp__codegraph__codegraph_context',
          ok: false,
          isError: true,
          content: [{ text: message + ' privado' }],
        },
        log,
      );
      const raw = readFileSync(log, 'utf8').trim();
      assert.doesNotMatch(raw, /privado/);
      assert.equal(JSON.parse(raw.split('\n').at(-1)!).failureKind, kind);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it('termina la enumeración paginada y rechaza un cursor estancado sin informar ausencias falsas', async () => {
  const names = await listedNames(async (cursor) =>
    cursor === undefined
      ? { tools: [{ name: 'one' }], nextCursor: 'more' }
      : { tools: [{ name: 'one' }, { name: 'two' }] },
  );
  assert.deepEqual(names, ['one', 'two']);
  await assert.rejects(
    listedNames(async () => ({ tools: [], nextCursor: 'loop' })),
    /incompleto/,
  );
});

it('describe una operación de la segunda página sin divulgar valores ni otros esquemas', async () => {
  const list = async (cursor?: string) =>
    cursor
      ? {
          tools: [
            {
              name: 'lookup',
              inputSchema: {
                properties: {
                  symbol: { type: 'string', default: 'private' },
                  mode: { oneOf: [{ const: 'private' }] },
                },
                required: ['symbol'],
              },
            },
          ],
        }
      : { tools: [{ name: 'unrelated' }], nextCursor: 'page2' };
  assert.deepEqual(await inspectCatalog(list, 'lookup'), {
    description: {
      name: 'lookup',
      fields: [
        { name: 'symbol', type: 'string', required: true },
        { name: 'mode', type: '?', required: false },
      ],
    },
  });
  await assert.rejects(inspectCatalog(list, 'missing'), /ausente/);
});

itPrivate('no ejecuta una operación si se pide también su descripción', async () => {
  const spec = resolveServer('codegraph');
  assert.ok(spec);
  for (const options of [
    { describe: 'lookup', tool: 'lookup' },
    { describe: 'lookup', args: {} },
    { describe: ' ' },
  ]) {
    const out = await callServer(spec, options);
    assert.equal(out.ok, false);
    assert.match(out.error ?? '', /--describe/);
  }
});

function tempRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), 'mcp-call-'));
  mkdirSync(join(dir, 'config'), { recursive: true });
  return dir;
}

describe('puente MCP a demanda', () => {
  itPrivate('resuelve el comando canonico del registro', () => {
    const spec = resolveServer('rea');
    assert.ok(spec, 'rea debe estar en el registro');
    assert.equal(spec.source, 'registro');
    assert.ok(spec.command.length > 0);
    assert.ok(spec.args.length > 0);
  });

  itPrivate('resuelve tambien lo declarado en el canon del repo', () => {
    const canon = readCanonServers();
    assert.ok(canon.length > 0, 'el canon .mcp.json declara servidores');
    const spec = resolveServer(canon[0].name);
    assert.ok(spec, 'debe resolverse el servidor del canon');
  });

  it('no inventa comandos para un servidor desconocido', () => {
    assert.equal(resolveServer('no-existe-este-servidor'), undefined);
  });

  itPrivate('el registro es la fuente de verdad y no el canon', () => {
    const registry = readRegistryServers();
    assert.ok(registry.length >= 10, 'el registro canonico tiene los servidores del stack');
    // Invariante (no valor): todo servidor del registro tiene una VIA de
    // invocacion. Un stdio se lanza por comando; un remoto se llama por url.
    // "Todo tiene command" era una forma de congelar el estado previo, cuando
    // todavia no habia MCPs remotos en el stack.
    for (const server of registry) {
      const hasWay = server.transport === 'http' ? Boolean(server.url) : server.command.length > 0;
      assert.ok(hasWay, `${server.name} no declara como invocarse`);
    }
  });

  it('la politica puede vetar el acceso (disabled-by-policy)', () => {
    const root = tempRoot();
    try {
      writeFileSync(
        join(root, 'config', 'mcp-lifecycle-policy.json'),
        JSON.stringify({
          servers: { rea: { activation: 'disabled-by-policy', management: 'host-managed' } },
        }),
      );
      const refusal = policyRefusal('rea', root);
      assert.ok(refusal, 'debe negarse con el motivo');
      assert.match(refusal, /politica/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('sin veto de politica no hay negativa', () => {
    const root = tempRoot();
    try {
      writeFileSync(
        join(root, 'config', 'mcp-lifecycle-policy.json'),
        JSON.stringify({
          servers: { rea: { activation: 'on-demand', management: 'host-managed' } },
        }),
      );
      assert.equal(policyRefusal('rea', root), undefined);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('la llamada queda en un formato que el detector de invocaciones reconoce', () => {
    const root = tempRoot();
    try {
      const log = join(root, 'mcp-calls.jsonl');
      recordCall(
        {
          at: new Date().toISOString(),
          tool: 'mcp__rea__rea_files',
          server: 'rea',
          ms: 12,
          isError: false,
          ok: true,
        },
        log,
      );
      assert.ok(existsSync(log));
      const line = readFileSync(log, 'utf-8').trim();
      const hits = extractInvocations(line);
      assert.equal(hits.length, 1, 'el detector debe ver UNA invocacion');
      assert.equal(hits[0].tool, 'mcp__rea__rea_files');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  itPrivate('un MCP remoto se resuelve por url, no por comando', () => {
    const spec = resolveServer('mercadopago');
    assert.ok(spec, 'mercadopago debe estar en el registro');
    assert.equal(spec.transport, 'http');
    assert.match(spec.url ?? '', /^https:\/\//);
  });

  itPrivate('todo servidor de la politica es alcanzable por el puente', () => {
    // El gap medido 2026-11-18: filesystem, chrome-devtools, memory, browse y
    // mercadopago estaban en la POLITICA pero NO en el registro -> el puente
    // respondia "no hay entrada canonica" y la capacidad era inalcanzable.
    const policy = JSON.parse(
      readFileSync(join(process.cwd(), 'config', 'mcp-lifecycle-policy.json'), 'utf-8'),
    ) as { servers: Record<string, { activation?: string }> };
    const unreachable: string[] = [];
    for (const [server, entry] of Object.entries(policy.servers)) {
      if (entry.activation === 'disabled-by-policy') continue;
      if (!resolveServer(server)) unreachable.push(server);
    }
    assert.deepEqual(unreachable, [], `capacidades inalcanzables: ${unreachable.join(', ')}`);
  });
});
