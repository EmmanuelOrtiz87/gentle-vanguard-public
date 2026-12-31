import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { antigravityFixture } from '../../src/tools/antigravity-lab.js';
import { runSync } from '../../src/core/run-command.js';

function setup() {
  const local = mkdtempSync(join(tmpdir(), 'gv-lab-'));
  const base = join(local, 'GentleVanguard');
  mkdirSync(base);
  const home = mkdtempSync(join(base, 'gv-agy-'));
  return { home, local, env: { ...process.env, LOCALAPPDATA: local } };
}
test('real child receives only the dummy provider and local target without inherited auth', () => {
  const { home, env } = setup();
  const fixture = antigravityFixture(
    home,
    {
      ...env,
      GOOGLE_APPLICATION_CREDENTIALS: 'sensitive',
      AGY_ADC_AUTH: 'true',
      GEMINI_API_KEY: 'sensitive',
      GOOGLE_GEMINI_BASE_URL: 'https://example.invalid',
    },
    process.cwd(),
  );
  assert.deepEqual(fixture.settings, { modelProvider: 'gemini' });
  assert.equal(fixture.settingsPath, join(home, '.gemini', 'antigravity-cli', 'settings.json'));
  const probe = runSync(
    process.execPath,
    [
      '-e',
      `
    const e=process.env
    const same=['HOME','USERPROFILE','APPDATA','LOCALAPPDATA','TEMP','TMP','XDG_CONFIG_HOME','XDG_DATA_HOME','XDG_STATE_HOME','XDG_CACHE_HOME'].every(k=>e[k]===process.cwd())
    const absent=['GOOGLE_APPLICATION_CREDENTIALS','AGY_ADC_AUTH','OPENAI_API_KEY','NODE_OPTIONS','GITHUB_TOKEN'].every(k=>!(k in e))
    if(!same || !absent || e.GEMINI_API_KEY!=='gv-invalid-local-fixture'||e.GOOGLE_GEMINI_BASE_URL!=='http://127.0.0.1:1')process.exitCode=1
  `,
    ],
    { env: fixture.env, cwd: home, windowsHide: true },
  );
  assert.equal(probe.status, 0);
  assert.deepEqual(readdirSync(home), []);
});
test('rejects account directories, workspace descendants, arbitrary roots and previous profiles', () => {
  const { home, local, env } = setup();
  assert.throws(() => antigravityFixture(home, env, local));
  assert.throws(() => antigravityFixture(local, env, process.cwd()));
  assert.throws(() => antigravityFixture(home, { ...env, LOCALAPPDATA: undefined }, process.cwd()));
  assert.throws(() => antigravityFixture('relative', env, process.cwd()));
  writeFileSync(join(home, 'previous'), '');
  assert.throws(() => antigravityFixture(home, env, process.cwd()));
});
