import { describe, it } from 'node:test';
import assert from 'node:assert';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { runNpxTsxSync } from '../../src/core/run-command.js';
import { readJsonOrThrow } from '../../src/core/json-io.js';
import { resolve } from 'node:path';
import {
  buildContentHashes,
  FULL_REBUILD_SCRIPT,
} from '../../src/skills/skill-embedder-incremental.js';

const ROOT = resolve(import.meta.dirname, '..', '..');

describe('skills-discovery', () => {
  it('maps the derived skill artifacts to the full local generator', () => {
    const { scripts } = readJsonOrThrow<{ scripts: Record<string, string> }>(
      resolve(ROOT, 'package.json'),
    );
    const { derivedArtifacts } = readJsonOrThrow<{
      derivedArtifacts: Array<{ path: string; generator?: string }>;
    }>(resolve(ROOT, 'config/declarations.json'));
    for (const path of [
      '.atl/skill-embeddings.json',
      '.atl/skill-meta.json',
      '.atl/ml-embeddings',
    ]) {
      const generator = derivedArtifacts.find((artifact) => artifact.path === path)?.generator;
      assert.ok(generator);
      assert.equal(
        scripts[generator],
        'node --import tsx src/skills/skill-embedder-incremental.ts --force',
      );
    }
  });

  it('reports failed cold and incremental rebuilds without refreshing metadata', (t) => {
    const dir = mkdtempSync(resolve(ROOT, '.skills-rebuild-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    for (const path of ['.git', 'config', 'src/skills', 'src/core', 'src/ml', '.atl']) {
      mkdirSync(resolve(dir, path), { recursive: true });
    }
    for (const module of [
      'skills/skill-embedder-incremental',
      'skills/skill-embedder',
      'skills/skill-registry-builder',
      'core/run-command',
      'core/windows-command',
      'core/json-io',
      'ml/model-session-state',
    ]) {
      const path = 'src/' + module + '.ts';
      copyFileSync(resolve(ROOT, path), resolve(dir, path));
    }
    writeFileSync(resolve(dir, 'package.json'), '{"type":"module","private":true}');
    writeFileSync(resolve(dir, 'config/auto-delegation.json'), '{}');
    function skill(name: string, description: string) {
      const folder = resolve(dir, 'skills', name);
      mkdirSync(folder, { recursive: true });
      writeFileSync(
        resolve(folder, 'SKILL.md'),
        ['---', 'name: ' + name, 'description: ' + description, '---', '# Probe', ''].join('\n'),
      );
    }
    skill('probe', 'Local counter verification');
    skill('second', 'Review inventory records');
    const build = (...args: string[]) =>
      runNpxTsxSync('src/skills/skill-embedder-incremental.ts', args, { cwd: dir, timeout: 30000 });
    const index = resolve(dir, '.atl/skill-embeddings.json');
    const meta = resolve(dir, '.atl/skill-meta.json');
    mkdirSync(index);
    assert.equal(build().status, 1);
    assert.equal(existsSync(meta), false);
    rmSync(index, { recursive: true });
    assert.equal(build().status, 0);
    const previous = readFileSync(meta, 'utf8');
    assert.equal(readJsonOrThrow<{ totalSkills: number }>(meta).totalSkills, 2);
    assert.equal(readJsonOrThrow<{ skills: unknown[] }>(index).skills.length, 2);
    const hashes = readJsonOrThrow<{ contentHashes: object }>(meta).contentHashes;
    // A cache write can fail after the aggregate index has already been written.
    const perSkill = resolve(dir, '.atl/ml-embeddings/probe.json');
    rmSync(perSkill);
    mkdirSync(perSkill);
    assert.equal(build('--force').status, 1);
    assert.equal(readFileSync(meta, 'utf8'), previous);
    skill('probe', 'Modified local counter verification');
    assert.equal(build().status, 1);
    assert.equal(readFileSync(meta, 'utf8'), previous);
    rmSync(perSkill, { recursive: true });
    assert.equal(build().status, 0);
    assert.notDeepEqual(readJsonOrThrow<{ contentHashes: object }>(meta).contentHashes, hashes);
    rmSync(index);
    assert.equal(build().status, 0);
    assert.equal(readJsonOrThrow<{ skills: unknown[] }>(index).skills.length, 2);
  });

  it('src/skill-recommender.ts exists', () => {
    assert.ok(existsSync(resolve(ROOT, 'src', 'skills', 'skill-recommender.ts')));
  });

  it('src/skill-embedder-incremental.ts exists', () => {
    assert.ok(existsSync(resolve(ROOT, 'src', 'skills', 'skill-embedder-incremental.ts')));
  });

  it('uses the native local embedder for full rebuilds', () => {
    assert.equal(FULL_REBUILD_SCRIPT, 'src/skills/skill-embedder.ts');
  });

  it('builds deterministic content hashes without semantic embedding fallback', () => {
    const skills = { 'skill-a': 'agent-a', 'skill-b': 'agent-b' };
    assert.deepEqual(buildContentHashes(skills), buildContentHashes(skills));
    assert.equal(Object.keys(buildContentHashes(skills)).length, 2);
    assert.notEqual(
      buildContentHashes(skills)['skill-a'],
      buildContentHashes({ 'skill-a': 'agent-b' })['skill-a'],
    );
  });
});
