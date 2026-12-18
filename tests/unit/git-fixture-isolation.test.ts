import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';

test('el runner y su reintento aíslan Git aunque pre-push exporte un repositorio absoluto', (t) => {
  // Inside the checkout for tsx resolution. Both repositories belong to this test.
  const runtime = resolve('.runtime');
  mkdirSync(runtime, { recursive: true });
  const parent = mkdtempSync(join(runtime, 'gv-git-isolation-'));
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !/^(GIT_|NODE_TEST_CONTEXT)/i.test(k)),
  );
  const opts = { cwd: parent, env, windowsHide: true, encoding: 'utf8' as const };
  execFileSync('git', ['init', '-q'], opts);
  const gitDir = join(parent, '.git');
  const config = join(gitDir, 'config');
  const original = readFileSync(config);
  const dir = join(parent, 'tests', 'unit');
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, 'isolated.test.ts'),
    `
    import {execFileSync} from 'node:child_process';
    import {appendFileSync, mkdirSync, existsSync} from 'node:fs';
    const retry = existsSync('attempts');
    const cwd = retry ? 'second' : 'first';
    mkdirSync(cwd);
    const git = (...args) => execFileSync('git', args, {cwd, windowsHide:true});
    git('init','-q');
    git('config','--local','user.name','isolated');
    appendFileSync('attempts', cwd+'\\n');
    if (process.env.GIT_INDEX_FILE || process.env.GIT_CONFIG_COUNT || process.env.GIT_CONFIG_VALUE_0)
      throw Error('inherited Git context');
    if (!retry) throw Error('exercise the retry');
  `,
  );
  const result = spawnSync(
    process.execPath,
    [resolve('tests/unit/run-parallel.mjs'), '--workers=1'],
    {
      ...opts,
      timeout: 30000,
      stdio: 'pipe',
      env: {
        ...env,
        GIT_DIR: gitDir,
        GIT_WORK_TREE: parent,
        GIT_INDEX_FILE: join(gitDir, 'index'),
        GIT_CONFIG_COUNT: '1',
        GIT_CONFIG_KEY_0: 'core.autocrlf',
        GIT_CONFIG_VALUE_0: 'false',
      },
    },
  );
  assert.ok(
    readFileSync(config).equals(original),
    'El Git de la prueba modificó el repositorio padre',
  );
  assert.equal(result.status, 0, result.stderr);
  assert.equal(readFileSync(join(parent, 'attempts'), 'utf8'), 'first\nsecond\n');
  for (const attempt of ['first', 'second']) {
    assert.equal(
      execFileSync('git', ['-C', attempt, 'config', '--local', 'user.name'], opts).trim(),
      'isolated',
    );
  }
});
