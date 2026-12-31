import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { readJsonOrThrow } from '../../src/core/json-io.js';
import { runNpxTsxSync } from '../../src/core/run-command.js';
import {
  createCheckpoint,
  listCheckpoints,
  verifyCheckpoint,
} from '../../src/ops/checkpoint-manager.js';

const root = resolve(import.meta.dirname, '../..');
const config = readJsonOrThrow<{
  pipeline: { steps: { script: string; args?: string; enabled: boolean }[] };
}>(join(root, 'config/session-autostart.config.json'));

test('every configured startup retention step preserves more than five real checkpoints', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'gv-auto-retention-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, '.session'));
  mkdirSync(join(dir, 'config'));
  copyFileSync(
    join(root, 'config/session-autostart.config.json'),
    join(dir, 'config/session-autostart.config.json'),
  );
  for (let i = 0; i < 7; i++) {
    writeFileSync(join(dir, '.session', 'example'), String(i));
    createCheckpoint(dir, { checkpointId: 'ckpt-example-' + i, prune: false });
  }
  const steps = config.pipeline.steps.filter(
    (s) =>
      s.enabled &&
      ['src/ops/checkpoint-manager.ts', 'src/session/session-retention.ts'].includes(s.script),
  );
  assert.equal(steps.length, 2);
  for (const step of [
    ...steps,
    { script: 'src/session/session-retention.ts', args: 'prune --keep-checkpoints' },
  ]) {
    const result = runNpxTsxSync(join(root, step.script), step.args?.split(' ') ?? [], {
      cwd: dir,
      timeout: 15000,
    });
    assert.equal(result.status, 0, String(result.stderr));
    const items = listCheckpoints(dir);
    assert.equal(items.length, 7, step.script);
    for (const item of items) assert.equal(verifyCheckpoint(dir, item.id).status, 'INTACT');
  }
  const manual = runNpxTsxSync(join(root, 'src/ops/checkpoint-manager.ts'), ['prune', '3'], {
    cwd: dir,
    timeout: 15000,
  });
  assert.equal(manual.status, 0);
  assert.equal(listCheckpoints(dir).length, 3);
});

test('automatic callers inventory or explicitly preserve checkpoints', () => {
  const source = (name: string) => readFileSync(join(root, 'src', name + '.ts'), 'utf8');
  assert.doesNotMatch(
    source('session/session-cleanup-start'),
    /checkpoint-manager|pruneCheckpoints/,
  );
  const close = source('session/session-close/phases');
  assert.match(close, /checkpoint-manager\.ts',\s*\['list'\]/);
  assert.match(close, /'prune',\s*'--keep-checkpoints'/);
  for (const file of ['tokens/token-spike-guard', 'resilience/saga-orchestrator']) {
    assert.match(source(file), /\['create',\s*'--no-prune'/);
  }
});
