import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolvePorts } from '../../src/ports/index.js';
import { inspectContracts } from '../../src/tools/application-contracts.js';
import { readJsonOrThrow } from '../../src/core/json-io.js';

const { layers } = readJsonOrThrow<{
  layers: Array<{ id: string; path: string; canDependOn: string[] }>;
}>('config/architecture-rules.json');
const fixture: [string, string][] = [
  [
    'src/presentation/ui.ts',
    "import {ok} from '../application/main.js'; import '../infrastructure/db.js';",
  ],
  ['src/application/main.ts', "export * from '../domain/model.js'"],
  ['apps/a/consumer.ts', "import {type Input,run} from '../b/api.js';"],
  ['apps/b/api.ts', "export * from '../../src/kit/tool.js';"],
  ['src/kit/tool.ts', "import '../../apps/a/consumer.js';"],
  [
    'apps/c/api.ts',
    "import type {Input} from '../a/consumer.js'; export {type X} from '../b/api.js'",
  ],
  ['apps/a/model.ts', "import '../c/api.js'; // import '../d/stale.js'"],
];

test('the real layer rules distinguish forbidden UI to infrastructure from valid application access', () => {
  const { storage } = resolvePorts({ env: { GV_STORAGE: 'memory' } });
  try {
    const result = inspectContracts(fixture, storage, layers);
    assert.deepEqual(result.forbidden, [
      { from: 'src/presentation/ui.ts', to: 'src/infrastructure/db.js', typeOnly: false },
    ]);
    assert.deepEqual(result.cyclicDirections, [
      'apps/a -> apps/b',
      'apps/b -> src/kit',
      'src/kit -> apps/a',
    ]);
    assert.equal(result.cross.length, 6);
    assert.equal(result.cross.filter((e) => e.typeOnly).length, 2);
    assert.throws(() => inspectContracts(fixture, storage, layers), /empty contract index/);
  } finally {
    storage.close();
  }
});

test('real adapters agree without reading the live store', () => {
  const sqlitePath = join(mkdtempSync(join(tmpdir(), 'gv-contracts-')), 'snapshot.db');
  const db = resolvePorts({ env: { GV_STORAGE: 'sqlite-disk' }, sqlitePath });
  const memory = resolvePorts({ env: { GV_STORAGE: 'memory' } });
  try {
    assert.equal(db.adapters.storage, 'sqlite-disk');
    assert.equal(memory.adapters.storage, 'memory');
    assert.throws(() => inspectContracts([], memory.storage, layers), /No TypeScript/);
    assert.deepEqual(
      inspectContracts(fixture, db.storage, layers),
      inspectContracts(fixture, memory.storage, layers),
    );
  } finally {
    db.storage.close();
    memory.storage.close();
  }
});
