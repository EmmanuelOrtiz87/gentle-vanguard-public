import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { readJsonOrThrow } from '../../src/core/json-io.js';
import { runSync, runNpxTsxSync } from '../../src/core/run-command.js';
import { resolveCodeGraphJs } from '../../src/integrations/codegraph-paths.js';
import { provisionCodegraphScope } from '../../src/integrations/codegraph-scope.js';

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'gv57-scope-'));
  const dir = join(root, '.codegraph');
  mkdirSync(dir);
  return { root, file: join(dir, 'config.json') };
}

test('preserves custom configuration and exact backup, second application is a no-op', () => {
  const { root, file } = fixture();
  const config = { include: ['**/*.ts'], exclude: ['legacy/**', '.runtime/**'], custom: 42 };
  const original = '\uFEFF' + JSON.stringify(config) + '\r\n';
  writeFileSync(file, original);
  const result = provisionCodegraphScope(root);
  assert.ok(result.backup);
  assert.equal(readFileSync(result.backup, 'utf8'), original);
  assert.deepEqual(readJsonOrThrow(file), {
    ...config,
    exclude: [...config.exclude, '.session/**', '.tmp/**'],
  });
  const after = readFileSync(file, 'utf8');
  assert.equal(provisionCodegraphScope(root).changed, false);
  assert.equal(readFileSync(file, 'utf8'), after);
});

test('never invent defaults or replace malformed configuration', () => {
  const { root, file } = fixture();
  assert.equal(provisionCodegraphScope(root).changed, false);
  assert.equal(existsSync(file), false);
  for (const invalid of ['{', 'null', '{}', '{"exclude":"*"}', '{"exclude":[3]}']) {
    writeFileSync(file, invalid);
    assert.throws(() => provisionCodegraphScope(root));
    assert.equal(readFileSync(file, 'utf8'), invalid);
  }
});

test('autostart respects disabled state and provisions enabled configurations before indexing', () => {
  const { root, file } = fixture();
  const state = join(root, 'config', 'codegraph.config.json');
  mkdirSync(join(root, 'config'));
  const initial = '{"exclude":[]}';
  writeFileSync(file, initial);
  for (const enabled of [false, true]) {
    writeFileSync(state, JSON.stringify({ enabled }));
    const run = runNpxTsxSync('src/integrations/codegraph-sync-autostart.ts', ['--json'], {
      env: { ...process.env, GENTLE_VANGUARD_BASE_DIR: root },
      stdio: 'pipe',
    });
    assert.equal(run.status, 0, String(run.stderr));
    assert.deepEqual(readJsonOrThrow(file), {
      exclude: enabled ? ['.runtime/**', '.session/**', '.tmp/**'] : [],
    });
  }
});

const entry = resolveCodeGraphJs();
test(
  'installed CodeGraph indexes only intended paths on fresh and rebuilt fixtures',
  { skip: entry ? false : 'CodeGraph not installed' },
  () => {
    assert.ok(entry);
    const root = mkdtempSync(join(tmpdir(), 'gv57-index-'));
    const cli = (...args: string[]) => {
      const result = runSync(process.execPath, [entry, ...args], {
        cwd: root,
        stdio: 'pipe',
        timeout: 30000,
      });
      assert.equal(result.status, 0, String(result.stderr));
    };
    const paths = () => {
      const db = new DatabaseSync(join(root, '.codegraph', 'codegraph.db'), { readOnly: true });
      try {
        return db
          .prepare('SELECT path FROM files ORDER BY path')
          .all()
          .map((row) => row.path);
      } finally {
        db.close();
      }
    };
    const keep = [
      'src',
      'tests',
      'apps/real/.session',
      'apps/real/.runtime',
      'apps/real/.tmp',
      '.tmp-other',
      '.runtime-other',
      '.session-other',
    ];
    const omit = ['.runtime/lab', '.session/checkpoints', '.tmp/lab'];
    for (const folder of [...keep, ...omit]) {
      mkdirSync(join(root, folder), { recursive: true });
      writeFileSync(join(root, folder, 'example.ts'), 'export function example(){return 42}');
    }
    cli('init', '.');
    const scope = provisionCodegraphScope(root);
    assert.ok(scope.backup);
    cli('index', '.');
    const expected = keep.map((dir) => dir + '/example.ts').sort();
    assert.deepEqual(paths(), expected);
    // Simulate the previous configuration without touching the workspace index.
    writeFileSync(join(root, '.codegraph', 'config.json'), readFileSync(scope.backup));
    cli('index', '--force', '.');
    assert.equal(paths().length, keep.length + omit.length);
    provisionCodegraphScope(root);
    cli('index', '--force', '.');
    assert.deepEqual(paths(), expected);
  },
);
