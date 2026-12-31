import assert from 'node:assert/strict';
import { existsSync, realpathSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { runSync } from '../../src/core/run-command.js';
import { test } from 'node:test';
import { compareAnswer, parseMarkers, prepareLab } from '../../src/integrations/client-lab.js';

const hosts = ['opencode', 'codex', 'minimax', 'copilot', 'antigravity'];
const text = ['GV-LAB-8', ...hosts.map((key, i) => key + '=' + String(i).padStart(16, 'a'))].join(
  '\n',
);
test('lab rejects malformed, ambiguous, absent and repeated values before writing', () => {
  for (const bad of [
    text.slice(1),
    text + '\ncodex=9999999999999999',
    text.replace('codex=', 'x='),
    text.replace('aaaaa1', 'aaaaa0'),
    text.replace('aaaaa0', 'aaaaaZ'),
  ]) {
    assert.throws(() => parseMarkers(bad));
  }
  assert.throws(() => prepareLab(-1, text));
});
test('five distinct workspaces, no global configuration, no answers in prompts', (t) => {
  const markers = parseMarkers(text);
  const { manifest, challenges } = prepareLab(123, text);
  const lab = dirname(manifest);
  t.after(() => {
    const path = relative(tmpdir(), lab);
    assert.ok(!path.includes(sep) && path.startsWith('gv-client-lab-'));
    rmSync(lab, { recursive: true, force: true, maxRetries: 4 });
  });
  assert.ok(existsSync(manifest));
  assert.deepEqual(
    challenges.map((c) => c.host),
    hosts,
  );
  const folders = new Set(challenges.map((c) => c.folder));
  assert.equal(folders.size, 5);
  const paths: Record<string, string> = {
    opencode: '.opencode',
    copilot: '.github',
    antigravity: '.antigravity',
  };
  for (const c of challenges) {
    assert.equal(c.folder, join(lab, c.host));
    const dir = paths[c.host];
    assert.deepEqual(readdirSync(c.folder).sort(), (dir ? ['.git', dir] : ['.git']).sort());
    const root = runSync('git', ['rev-parse', '--show-toplevel'], {
      cwd: c.folder,
      timeout: 10000,
    });
    assert.equal(root.status, 0);
    assert.equal(realpathSync(root.stdout.trim()), realpathSync(c.folder));
    const remotes = runSync('git', ['remote'], { cwd: c.folder, timeout: 10000 });
    assert.equal(remotes.status, 0);
    assert.equal(remotes.stdout.trim(), '');
    const skill = dir
      ? readFileSync(join(c.folder, dir, 'skills/gv-lab/SKILL.md'), 'utf8').match(
          /es ([a-f0-9]{16})\./,
        )?.[1]
      : 'Nexus';
    assert.ok(skill);
    const mcp = markers.get(c.host)!;
    for (const expected of [skill, mcp]) {
      assert.ok(!c.prompt.includes(expected));
      assert.ok(!readFileSync(manifest, 'utf8').includes(expected));
    }
    assert.deepEqual(compareAnswer(c, skill + ' ' + mcp), { skill: true, mcp: true });
    assert.deepEqual(compareAnswer(c, 'AUSENTE ' + mcp), { skill: false, mcp: true });
    assert.deepEqual(compareAnswer(c, skill + ' AUSENTE'), { skill: true, mcp: false });
    assert.deepEqual(compareAnswer(c, mcp + ' ' + skill), { skill: false, mcp: false });
    assert.deepEqual(compareAnswer(c, skill + ' ' + mcp + ' extra'), { skill: false, mcp: false });
  }
});
