import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { run, runSync, runNpxTsx } from '../../src/core/run-command.js';
import { once } from 'node:events';
import {
  bindModelSession,
  modelConversationEnv,
  modelStatePath,
  saveSelection,
  readSelection,
} from '../../src/ml/model-session-state.js';

test('las claves de los procesos quedan bajo runtime y no revelan identificadores', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'gv-model-state-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const a = modelStatePath(root, { GV_MODEL_SESSION_ID: '../../privado' });
  const b = modelStatePath(root, { GV_MODEL_SESSION_ID: 'privado' });
  assert.ok(a.startsWith(join(root, '.runtime', 'model-sessions')));
  assert.ok(!a.includes('privado'));
  assert.notEqual(a, b);
  const codex = modelStatePath(root, { CODEX_THREAD_ID: 'privado' });
  assert.notEqual(codex, b);
  assert.notEqual(codex, modelStatePath(root, { CODEX_THREAD_ID: 'otro' }));
  assert.equal(
    b,
    modelStatePath(root, { CODEX_THREAD_ID: 'otro', GV_MODEL_SESSION_ID: 'privado' }),
  );
  const anonymous: NodeJS.ProcessEnv = {};
  const path = modelStatePath(root, anonymous);
  assert.notEqual(path, join(root, '.runtime/model-active.json'));
  assert.equal(modelStatePath(root, anonymous), path);
  assert.equal(modelStatePath(root, { ...anonymous }), path);
  assert.notEqual(path, modelStatePath(root, {}));
  saveSelection(a, { model: 'opencode/a', provider: 'opencode' });
  saveSelection(b, { model: 'opencode/b', provider: 'opencode' });
  saveSelection(a, { model: 'opencode/c', provider: 'opencode' });
  assert.equal(readSelection(a)?.model, 'opencode/c');
  assert.equal(readSelection(b)?.model, 'opencode/b');
});

test('dos procesos guardan decisiones independientes al mismo tiempo', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'gv-model-processes-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const source = pathToFileURL(
    resolve(import.meta.dirname, '../../src/ml/model-session-state.ts'),
  ).href;
  const results = await Promise.all(
    ['a', 'b'].map(async (id) => {
      const child = run(
        process.execPath,
        [
          '--import',
          'tsx',
          '--input-type=module',
          '-e',
          `
      import { modelStatePath, saveSelection } from ${JSON.stringify(source)};
      const file = modelStatePath(process.argv[1]);
      for(let i=0;i<20;i++) saveSelection(file, { model: process.env.GV_MODEL_SESSION_ID + i, provider: 'sim' });
    `,
          root,
        ],
        { env: { GV_MODEL_SESSION_ID: id }, timeout: 15000 },
      );
      return once(child, 'close');
    }),
  );
  for (const [code] of results) assert.equal(code, 0);
  for (const id of ['a', 'b']) {
    assert.equal(
      readSelection(modelStatePath(root, { GV_MODEL_SESSION_ID: id }))?.model,
      id + '19',
    );
  }
});

test('dos sesiones alternan modelos sin contaminar el canon ni el estado vecino', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'gv-model-isolation-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const source = resolve(import.meta.dirname, '../..');
  const script = (session: string, ...args: string[]) =>
    runSync(
      process.execPath,
      [
        '--import',
        pathToFileURL(join(source, 'node_modules/tsx/dist/loader.mjs')).href,
        join(source, 'src/ml/model-fallback-runtime.ts'),
        ...args,
      ],
      { cwd: root, env: { GV_MODEL_SESSION_ID: session }, timeout: 20000 },
    );
  const model = (capabilities: string[]) => ({
    provider: 'opencode',
    health: { status: 'available' },
    capabilities,
  });
  const registry = JSON.stringify({
    models: {
      'opencode/a': model(['tools']),
      'opencode/b': model(['tools']),
      'opencode/chat': model(['chat']),
    },
    routingRules: {
      orchestrator: { primary: 'opencode/a' },
      subagents: { default: 'opencode/a', inheritFromOrchestrator: true },
    },
  });
  mkdirSync(join(root, 'config'));
  mkdirSync(join(root, '.runtime'));
  const config = join(root, 'config/model-health-registry.json');
  const canonical = join(root, 'opencode.json');
  const shared = join(root, '.runtime/model-active.json');
  writeFileSync(config, registry);
  writeFileSync(canonical, '{"agent":{"orchestrator":{}}}');
  writeFileSync(shared, '{"model":"opencode/a"}');
  for (const id of ['a', 'b']) {
    const res = script(id, '--switch-model', 'opencode/' + id, 'simulated quota');
    assert.equal(res.status, 0, res.stderr);
  }
  assert.match(script('a', '--get-current').stdout, /opencode\/a/);
  assert.match(script('b', '--get-current').stdout, /opencode\/b/);
  for (const invalid of ['opencode/chat', 'opencode/unknown']) {
    assert.notEqual(script('b', '--switch-model', invalid).status, 0);
  }
  assert.match(script('b', '--get-current').stdout, /opencode\/b/);
  assert.equal(readFileSync(config, 'utf8'), registry);
  assert.equal(readFileSync(canonical, 'utf8'), '{"agent":{"orchestrator":{}}}');
  assert.equal(readFileSync(shared, 'utf8'), '{"model":"opencode/a"}');
});

test('la CLI y la recuperación por proveedor respetan el perfil global y la sesión vecina', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'gv-model-home-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const source = resolve(import.meta.dirname, '../..');
  const cli = 'scripts/utilities/MODEL-ROUTER/model-switch.ts';
  for (const dir of [
    'config',
    '.config/opencode',
    'scripts/utilities/MODEL-ROUTER',
    'src/ml',
    'src/core',
  ]) {
    mkdirSync(join(root, dir), { recursive: true });
  }
  for (const path of [cli, 'src/ml/model-session-state.ts', 'src/core/json-io.ts']) {
    copyFileSync(join(source, path), join(root, path));
  }
  const home = join(root, '.config/opencode/opencode.json');
  const global = '{"model":"unchanged"}';
  writeFileSync(home, global);
  writeFileSync(join(root, 'opencode.json'), '{}');
  const model = 'opencode-zen-C/big-pickle';
  const backup = 'opencode-zen-C/backup';
  const a = { GV_MODEL_SESSION_ID: 'test-a' };
  const b = { GV_MODEL_SESSION_ID: 'test-b' };
  saveSelection(modelStatePath(root, b), { model, provider: 'opencode-zen-C' });
  const runCli = (file: string, ...args: string[]) => {
    const res = runSync(
      process.execPath,
      [
        '--import',
        pathToFileURL(join(source, 'node_modules/tsx/dist/loader.mjs')).href,
        file,
        ...args,
      ],
      {
        cwd: root,
        env: { ...a, HOME: root, USERPROFILE: root },
        timeout: 20000,
      },
    );
    assert.equal(res.status, 0, res.stderr + res.stdout);
    return res.stdout;
  };
  const output = runCli(join(root, cli), 'switch', model);
  assert.equal(readSelection(modelStatePath(root, a))?.model, model, output);
  assert.equal(readFileSync(home, 'utf8'), global);
  writeFileSync(
    join(root, 'config/model-health-registry.json'),
    JSON.stringify({
      models: { [backup]: { provider: 'opencode-zen-C', capabilities: ['tools'] } },
    }),
  );
  writeFileSync(
    join(root, 'config/model-health.json'),
    JSON.stringify({
      enabled: true,
      logSources: ['test.log'],
      cooldownMinutes: 10,
      maxDetectionsPerModel: 1,
      signatures: [
        { id: 'quota', pattern: 'testQuota', severity: 'critical', action: 'switch-to-fallback' },
      ],
      fallbackModel: backup,
    }),
  );
  writeFileSync(
    join(root, 'test.log'),
    'timestamp=' + new Date().toISOString() + ' level=ERROR modelID=' + model + ' error=testQuota',
  );
  const result = runCli(join(source, 'src/ml/model-provider-healer.ts'));
  assert.equal(readSelection(modelStatePath(root, a))?.model, backup, result);
  assert.equal(readSelection(modelStatePath(root, b))?.model, model);
  assert.equal(readFileSync(home, 'utf8'), global);
  assert.equal(readFileSync(join(root, 'opencode.json'), 'utf8'), '{}');
});

test('cada herramienta separa sesiones y nombres de proveedores sin ajustes manuales', () => {
  const root = tmpdir();
  const paths = new Set<string>();
  for (const key of [
    'OPENCODE_SESSION_ID',
    'ZCODE_SESSION_ID',
    'CODEX_THREAD_ID',
    'MINIMAX_SESSION_ID',
    'COPILOT_SESSION_ID',
    'ANTIGRAVITY_SESSION_ID',
    'KIMI_SESSION_ID',
    'QODER_SESSION_ID',
  ]) {
    const env = { [key]: 'mismo-id', GV_SESSION_ID: 'misma-base' };
    const first = modelStatePath(root, env);
    const second = modelStatePath(root, { ...env, [key]: 'otra' });
    assert.notEqual(first, second, key);
    assert.equal(first, modelStatePath(root, { [key]: 'mismo-id' }), key);
    paths.add(first);
    paths.add(second);
  }
  assert.equal(paths.size, 16);
  assert.equal(
    modelStatePath(root, { GV_SESSION_ID: 's' }),
    modelStatePath(root, { GENTLE_VANGUARD_SESSION_ID: 's' }),
  );
  assert.notEqual(
    modelStatePath(root, { GV_SESSION_ID: 's' }),
    modelStatePath(root, { GV_SESSION_ID: 't' }),
  );
});

test('cada host consulta su alias solo si la identidad principal está vacía', () => {
  for (const [primary, alias] of [
    ['CODEX_THREAD_ID', 'CODEX_SESSION_ID'],
    ['COPILOT_SESSION_ID', 'GITHUB_COPILOT_SESSION_ID'],
    ['ANTIGRAVITY_SESSION_ID', 'ANTIGRAVITY_CONVERSATION_ID'],
    ['KIMI_SESSION_ID', 'KIMI_CODE_SESSION_ID'],
  ]) {
    const expected = modelStatePath(tmpdir(), { [primary]: 'actual' });
    let reads = 0;
    const env = {
      [primary]: ' actual ',
      get [alias]() {
        reads++;
        return 'actual';
      },
    };
    assert.equal(modelStatePath(tmpdir(), env), expected);
    assert.equal(reads, 0, primary);
    env[primary] = ' ';
    assert.equal(modelStatePath(tmpdir(), env), expected);
    assert.equal(reads, 1, alias);
  }
});

test('el arranque conserva la identidad y separa dos inicios del mismo segundo', () => {
  const root = tmpdir();
  const known = { GV_SESSION_ID: 'entrada' };
  const first = modelStatePath(root, known);
  bindModelSession(known);
  assert.equal(modelStatePath(root, { ...known, GV_SESSION_ID: 'generada' }), first);
  const a: NodeJS.ProcessEnv = {};
  const b: NodeJS.ProcessEnv = {};
  bindModelSession(a);
  bindModelSession(b);
  assert.notEqual(
    modelStatePath(root, { ...a, GV_SESSION_ID: 'mismo-segundo' }),
    modelStatePath(root, { ...b, GV_SESSION_ID: 'mismo-segundo' }),
  );
  const parent = { CODEX_THREAD_ID: 'padre', GV_SESSION_ID: 'base' };
  const nested = { ...parent, KIMI_SESSION_ID: 'a' };
  assert.notEqual(
    modelStatePath(root, nested),
    modelStatePath(root, { ...nested, KIMI_SESSION_ID: 'b' }),
  );
  assert.equal(
    modelStatePath(root, { ...nested, GV_ACTIVE_TOOL: 'Kimi' }),
    modelStatePath(root, { KIMI_SESSION_ID: 'a' }),
  );
});

test('sin señales del host, dos árboles reales no comparten selección y cada hijo hereda la suya', () => {
  const root = mkdtempSync(join(tmpdir(), 'gv-anonymous-model-'));
  try {
    const moduleUrl = pathToFileURL(
      resolve(import.meta.dirname, '../../src/ml/model-session-state.ts'),
    ).href;
    const commandUrl = pathToFileURL(
      resolve(import.meta.dirname, '../../src/core/run-command.ts'),
    ).href;
    const reader = `import {modelStatePath,readSelection} from ${JSON.stringify(moduleUrl)};
      console.log(readSelection(modelStatePath(process.argv[1]))?.model);`;
    const owner = `
      import {modelStatePath,readSelection,saveSelection} from ${JSON.stringify(moduleUrl)};
      import {runSync} from ${JSON.stringify(commandUrl)};
      for(const key of Object.keys(process.env)) {
        if (/(SESSION_ID|THREAD_ID|CONVERSATION_ID|GV_MODEL_.*ID)$/i.test(key)) delete process.env[key];
      }
      const file = modelStatePath(process.argv[1]);
      if (readSelection(file)) throw Error('otra sesión ya escribió aquí');
      saveSelection(file,{model:process.argv[2],provider:'sim'});
      const child = runSync(process.execPath,['--import','tsx','--input-type=module','-e',${JSON.stringify(reader)},process.argv[1]],{timeout:10000});
      if(child.status!==0) throw Error(child.stderr);
      console.log(child.stdout.trim());
    `;
    for (const id of ['primero', 'segundo']) {
      const result = runSync(
        process.execPath,
        ['--import', 'tsx', '--input-type=module', '-e', owner, root, id],
        { timeout: 20000 },
      );
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stdout.trim(), id);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

function bridgeFixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'gv-model-bridge-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'config'));
  writeFileSync(
    join(root, 'config/model-health-registry.json'),
    JSON.stringify({
      models: Object.fromEntries(
        ['mock/a', 'mock/b'].map((id) => [id, { provider: 'mock', capabilities: ['tools'] }]),
      ),
      routingRules: { orchestrator: { primary: 'initial' } },
    }),
  );
  return root;
}

test('las conversaciones usan la ruta nativa aunque el puente herede otra selección', () => {
  const parent = {
    GV_MODEL_SESSION_ID: 'padre',
    CODEX_THREAD_ID: 'padre',
    ZCODE_SESSION_ID: 'otra',
  };
  const child = { ...parent, ...modelConversationEnv('antigravity', ' actual ') };
  assert.equal(
    modelStatePath(tmpdir(), child),
    modelStatePath(tmpdir(), { ANTIGRAVITY_CONVERSATION_ID: 'actual' }),
  );
  assert.notEqual(
    modelStatePath(tmpdir(), child),
    modelStatePath(tmpdir(), modelConversationEnv('minimax', 'actual')),
  );
  assert.throws(() => modelConversationEnv('zcode', '  '), /identidad/);
  assert.throws(() => modelConversationEnv('zcode', 'a\0b'), /identidad/);
});

test('un puente compartido conserva dos conversaciones con identidad explícita por comando', async (t) => {
  const cwd = bridgeFixture(t);
  const cli = resolve(import.meta.dirname, '../../src/ml/model-fallback-runtime.ts');
  const parent = process.env.GV_MODEL_SESSION_ID;
  async function command(chat: string, ...args: string[]) {
    const child = runNpxTsx(cli, args, {
      cwd,
      env: modelConversationEnv('zcode', chat),
      timeout: 10000,
    });
    let output = '';
    child.stdout!.on('data', (chunk) => (output += chunk));
    assert.equal((await once(child, 'close'))[0], 0);
    return output.trim();
  }
  await Promise.all([
    command('chat-a', '--switch-model', 'mock/a'),
    command('chat-b', '--switch-model', 'mock/b'),
  ]);
  const reads = ['chat-b', 'chat-a', 'chat-c'].map((chat) => command(chat, '--get-current'));
  assert.deepEqual(await Promise.all(reads), [
    'Modelo actual: mock/b',
    'Modelo actual: mock/a',
    'Modelo actual: initial',
  ]);
  assert.equal(process.env.GV_MODEL_SESSION_ID, parent);
});

test('OpenCode entrega el chat al selector sin cambiar el entorno de otros comandos', async (t) => {
  const {
    default: { server: ModelSession },
  } = await import('../../.opencode/plugins/model-session.js');
  const hook = (await ModelSession({} as Parameters<typeof ModelSession>[0]))['shell.env']!;
  const cwd = bridgeFixture(t);
  const parent = { GV_MODEL_SESSION_ID: 'launcher', CODEX_THREAD_ID: 'outer' };
  const cli = resolve(import.meta.dirname, '../../src/ml/model-fallback-runtime.ts');
  async function command(sessionID: string | undefined, ...args: string[]) {
    const env = { ...parent };
    await hook({ cwd, sessionID }, { env });
    if (!sessionID) assert.deepEqual(env, parent);
    const child = runNpxTsx(cli, args, { cwd, env, timeout: 15000 });
    let output = '';
    child.stdout!.on('data', (chunk) => (output += chunk));
    assert.equal((await once(child, 'close'))[0], 0);
    return output.trim();
  }
  await Promise.all(['a', 'b'].map((id) => command(id, '--switch-model', 'mock/' + id)));
  assert.deepEqual(
    await Promise.all(['b', 'a', undefined].map((id) => command(id, '--get-current'))),
    ['Modelo actual: mock/b', 'Modelo actual: mock/a', 'Modelo actual: initial'],
  );
});

test('dos puentes sin identidad mantienen sus propios comandos TS desde el primer hijo', (t) => {
  const root = bridgeFixture(t);
  const launcher = pathToFileURL(
    resolve(import.meta.dirname, '../../src/core/run-command.ts'),
  ).href;
  const cli = resolve(import.meta.dirname, '../../src/ml/model-fallback-runtime.ts');
  const bridge = `
    import {runNpxTsx,runNpxTsxSync} from ${JSON.stringify(launcher)};
    import {once} from 'node:events';
    for(const key of Object.keys(process.env)) {
      if (/(SESSION_ID|THREAD_ID|CONVERSATION_ID|GV_MODEL_.*ID)$/i.test(key)) delete process.env[key];
    }
    const [,cwd,cli,id] = process.argv;
    const options={cwd,timeout:10000};
    const read=async()=>{
      const child=runNpxTsx(cli,['--get-current'],options);
      let output='';
      child.stdout.on('data',chunk=>output+=chunk);
      if((await once(child,'close'))[0]!==0) throw Error('lectura fallida');
      console.log(output.trim());
    };
    const sync=(...args)=>{
      const result=runNpxTsxSync(cli,args,options);
      if(result.status!==0) throw Error(result.stderr);
      return result.stdout.trim();
    };
    if(id==='mock/a') await read(); else console.log(sync('--get-current'));
    sync('--switch-model',id);
    await read();
    console.log(sync('--get-current'));
  `;
  for (const model of ['mock/a', 'mock/b']) {
    const result = runSync(
      process.execPath,
      ['--import', 'tsx', '--input-type=module', '-e', bridge, root, cli, model],
      { timeout: 45000 },
    );
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(
      result.stdout.trim().split(/\r?\n/),
      ['initial', model, model].map((id) => 'Modelo actual: ' + id),
    );
  }
});
