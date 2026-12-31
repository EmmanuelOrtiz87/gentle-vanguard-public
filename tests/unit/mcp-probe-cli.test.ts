import { definitionHash } from '../../src/mcp/security-gateway/mcp-security-gateway.js';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { it, type TestContext } from 'node:test';
import { runNpxTsxSync } from '../../src/core/run-command.js';
import { storeCached } from '../../src/tools/mcp-cache.js';

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'gv-probe-'));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
  mkdirSync(join(root, 'config'));
  function config(name: string, data: unknown) {
    writeFileSync(join(root, 'config', name + '.json'), JSON.stringify(data));
  }
  const server = 'offline';
  const tool = 'sample';
  config('mcp-demand-map', { intents: [{ id: 'sample-read', server, probe: { tool } }] });
  const definition = { name: tool, inputSchema: { type: 'object' } };
  const fingerprint = definitionHash(definition);
  config('mcp-tool-pins', { [server]: { [tool]: fingerprint } });
  // El catálogo responde por stdio. La ejecución directa falla sin proveedor ni red.
  const script = `require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
    const {method,id,params}=JSON.parse(line);
    if(id===undefined)return;
    const result=method==='initialize'?{protocolVersion:params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'offline',version:'1'}}:{tools:[${JSON.stringify(definition)}]};
    const body=method==='tools/call'?{error:{code:-32603,message:'offline'}}:{result};
    console.log(JSON.stringify({jsonrpc:'2.0',id,...body}));
  })`;
  config('mcp-registry', {
    servers: [{ name: server, command: process.execPath, args: ['-e', script] }],
  });
  config('mcp-cache-policy', { entries: [{ server, tool, ttlMinutes: 10 }] });
  assert.equal(
    storeCached(server, tool, { fingerprint, args: {} }, { ok: true, content: 'previous' }, root),
    true,
  );
  function cli(...args: string[]) {
    const result = runNpxTsxSync(resolve('src/tools/mcp-operability.ts'), args, {
      cwd: root,
      timeout: 20000,
    });
    assert.ifError(result.error);
    return result;
  }
  return { cli, config, receipts: join(root, '.runtime', 'mcp-operability') };
}

it('la ayuda termina sin ejecutar ni emitir un recibo', (t) => {
  const { cli, receipts } = fixture(t);
  const help = cli('--help');
  assert.equal(help.status, 0);
  assert.match(help.stdout, /--direct/);
  assert.equal(existsSync(receipts), false);
});

it('una selección vacía o un error de sintaxis no acredita operaciones', (t) => {
  const { cli, config, receipts } = fixture(t);
  for (const args of [
    ['--server', 'unknown'],
    ['--server'],
    ['--server='],
    ['--sever'],
    ['--server=offline', '--server=offline'],
  ]) {
    const result = cli(...args, '--json');
    assert.equal(result.status, 2, args.join(' '));
    assert.ok(JSON.parse(result.stdout).error);
  }
  config('mcp-demand-map', { intents: [] });
  assert.equal(cli().status, 2);
  assert.equal(existsSync(receipts), false);
});

it('el modo directo omite el acierto previo en ambos intentos y conserva el modo habitual', (t) => {
  const { cli, config } = fixture(t);
  const live = cli('--direct', '--server=offline', '--json');
  assert.equal(live.status, 1, live.stderr);
  const [failed] = JSON.parse(live.stdout).outcomes;
  assert.deepEqual(failed.sources, ['direct', 'direct']);
  assert.equal(failed.status, 'roto');
  const normal = cli('--server', 'sample-read', '--json');
  assert.equal(normal.status, 0);
  assert.deepEqual(JSON.parse(normal.stdout).outcomes[0].sources, ['cache']);
  config('mcp-tool-pins', {});
  assert.equal(cli('--json').status, 1);
});

it('la política de desactivación también rige antes de consultar la caché', (t) => {
  const { cli, config } = fixture(t);
  config('mcp-lifecycle-policy', { servers: { offline: { activation: 'disabled-by-policy' } } });
  const denied = cli('--json');
  assert.equal(denied.status, 1);
  const [outcome] = JSON.parse(denied.stdout).outcomes;
  assert.match(outcome.error, /politica/);
  assert.equal(outcome.sources, undefined);
});
