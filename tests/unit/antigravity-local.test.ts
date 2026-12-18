import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { matchesProfile, verifyFixture } from '../../src/integrations/antigravity-local.js';

test('only reviewed local plugin commands, versions, origin and binary hashes qualify', () => {
  const spec = { command: 'node', args: ['mcp/dist/notebook-mcp.js'], type: 'stdio' };
  const state = {
    installedFrom: { marketplace: 'antigravity-plugins-official', version: '1.4.0' },
  };
  const hash = '085ec7e38c68fbe87110671d56f9323225ae4d60ba9e1a202b7c3b84c8fa2690';
  assert.equal(matchesProfile('dak-notebook', state, spec, hash), true);
  for (const change of [
    { enabled: false },
    { disabledForReview: true },
    { installedFrom: { version: '1.4.0' } },
    { installedFrom: { ...state.installedFrom, version: '1.5.0' } },
  ]) {
    assert.equal(matchesProfile('dak-notebook', { ...state, ...change }, spec, hash), false);
  }
  for (const change of [
    { env: { NODE_OPTIONS: 'x' } },
    { args: ['other.js'] },
    { command: 'other' },
  ]) {
    assert.equal(matchesProfile('dak-notebook', state, { ...spec, ...change }, hash), false);
  }
  assert.equal(matchesProfile('dak-notebook', state, spec, 'changed'), false);
});

for (const server of ['dart-mcp-server', 'dak-notebook'] as const) {
  test(server + ' rejects generic success and requires output specific to this run', async (t) => {
    const makeDir = () => {
      const path = mkdtempSync(join(tmpdir(), 'gv-check-'));
      t.after(() => rmSync(path, { recursive: true, force: true }));
      return path;
    };
    assert.equal(await verifyFixture(server, makeDir(), async () => 'No errors'), false);
    const dir = makeDir();
    const calls: string[] = [];
    assert.equal(
      await verifyFixture(server, dir, async (name, args) => {
        calls.push(name);
        assert.doesNotMatch(JSON.stringify(args), /gvMissing/);
        if (name === 'roots') return 'Success';
        if (name === 'read_cell') {
          assert.deepEqual(args, { path: join(dir, 'sample.ipynb'), index: 0 });
          return readFileSync(join(dir, 'sample.ipynb'), 'utf8');
        }
        assert.equal(args.applyFixes, false);
        return 'check.dart undefined_identifier ' + readFileSync(join(dir, 'check.dart'), 'utf8');
      }),
      true,
    );
    assert.deepEqual(calls, server === 'dak-notebook' ? ['read_cell'] : ['roots', 'analyze_files']);
  });
}
