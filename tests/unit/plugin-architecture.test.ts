import { itPrivate } from './workspace-scope.js';
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { findPlugin, pluginScriptIssues } from '../../src/tools/plugin-manager.js';

const ROOT = resolve(import.meta.dirname, '..', '..');

describe('plugin-architecture', () => {
  itPrivate('revisa entry y hooks sin ejecutar código y señala scripts ausentes o externos', () => {
    const example = findPlugin('example-hello');
    assert.ok(example);
    assert.deepStrictEqual(pluginScriptIssues(example), []);
    const issues = pluginScriptIssues({
      ...example,
      manifest: { ...example.manifest, entry: 'missing-entry.ts' },
      hooks: [{ event: 'manual', script: '../../package.json' }],
    });
    assert.strictEqual(issues.length, 2);
    assert.match(issues[0], /missing-entry/);
    assert.match(issues[1], /fuera del directorio/);
  });
  it('src/skill-factory.ts exists', () => {
    assert.ok(existsSync(resolve(ROOT, 'src', 'skills', 'skill-factory.ts')));
  });

  it('src/skill-embedder.ts exists', () => {
    assert.ok(existsSync(resolve(ROOT, 'src', 'skills', 'skill-embedder.ts')));
  });
});
