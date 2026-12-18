#!/usr/bin/env node
/**
 * Unit Tests: Checkpoint Manager
 * Verifies the TS checkpoint manager contract using a temp root.
 * Self-contained: does not depend on the session pipeline having run beforehand.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { pathToFileURL } from 'url';
import { runCheckpointCreation, runStartupCheckpoint } from '../../src/ops/checkpoint-manager.ts';
import { runSync } from '../../src/core/run-command.ts';
import type { RunOptions, RunSyncResult } from '../../src/core/run-command.ts';

const ROOT = join(import.meta.dirname, '..', '..');
const SRC = pathToFileURL(join(ROOT, 'src', 'ops', 'checkpoint-manager.ts')).href;

function makeTempRoot(): string {
  const dir = join(tmpdir(), `ckpt-test-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`);
  mkdirSync(join(dir, '.session'), { recursive: true });
  return dir;
}

describe('Bounded checkpoint copying', () => {
  it('accepts the same UTF-8 BOM manifest for retention, listing, verification and recovery', async (t) => {
    const mod = await import(SRC);
    const root = makeTempRoot();
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const source = join(root, '.session', 'state');
    writeFileSync(source, 'original');
    const manifest = mod.createCheckpoint(root, { checkpointId: 'ckpt-bom', prune: false });
    writeFileSync(
      join(root, '.session/manifests/ckpt-bom.json'),
      '\uFEFF' + JSON.stringify(manifest),
    );
    assert.ok(mod.hasCheckpointManifest(root, 'ckpt-bom'));
    assert.equal(mod.listCheckpoints(root)[0].count, 1);
    assert.equal(mod.verifyCheckpoint(root, 'ckpt-bom').status, 'INTACT');
    writeFileSync(source, 'new');
    mod.restoreCheckpoint(root, 'ckpt-bom');
    assert.equal(readFileSync(source, 'utf8'), 'original');
  });

  it('counts only coherent manifests and leaves incomplete directories untouched', async (t) => {
    const mod = await import(SRC);
    const root = makeTempRoot();
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const session = join(root, '.session');
    writeFileSync(join(session, 'state'), 'ok');
    for (const checkpointId of ['a', 'b', 'c', 'd'])
      mod.createCheckpoint(root, { checkpointId, prune: false });
    const manifest = JSON.parse(readFileSync(join(session, 'manifests/d.json'), 'utf8'));
    const bad = {
      '0': null,
      e: '{',
      f: JSON.stringify(manifest),
      g: JSON.stringify({ ...manifest, checkpointId: 'g', count: 2 }),
      h: JSON.stringify({ ...manifest, checkpointId: 'h', files: [null] }),
      i: JSON.stringify({ ...manifest, checkpointId: 'i', totalSize: 99 }),
      j: null,
    };
    for (const [id, content] of Object.entries(bad)) {
      mkdirSync(join(session, 'checkpoints', id));
      if (content) writeFileSync(join(session, 'manifests', id + '.json'), content);
    }
    assert.deepStrictEqual(mod.pruneCheckpoints(root, 3), ['a']);
    for (const id of Object.keys(bad)) assert.ok(existsSync(join(session, 'checkpoints', id)));
    for (const id of ['b', 'c', 'd']) assert.equal(mod.verifyCheckpoint(root, id).status, 'INTACT');
  });

  it('preserves binary hashes, scan order, and exclusive reservation', async (t) => {
    const mod = await import(SRC);
    const root = makeTempRoot();
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const nested = join(root, '.session', 'nested');
    mkdirSync(nested);
    for (let i = 0; i < 19; i++)
      writeFileSync(join(nested, i + '.bin'), Buffer.alloc(i * 4001, 255 - i));
    const reference = mod.createCheckpoint(root, { prune: false });
    const result = await mod.createCheckpointAsync(root, { prune: false });
    assert.deepStrictEqual(result.files, reference.files);
    assert.equal(result.count, 19);
    assert.equal(result.totalSize, reference.totalSize);
    await assert.rejects(mod.createCheckpointAsync(root, { checkpointId: result.checkpointId }), {
      code: 'EEXIST',
    });
    assert.equal(mod.verifyCheckpoint(root, result.checkpointId).status, 'INTACT');
  });

  it('never commits or prunes after a file disappears between scan and copy', async (t) => {
    const mod = await import(SRC);
    const root = makeTempRoot();
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const source = join(root, '.session', 'volatile');
    writeFileSync(source, 'temporary');
    const siblings = ['x', 'y', 'z'];
    for (const name of siblings) writeFileSync(join(root, '.session', name), name.repeat(65536));
    for (const checkpointId of ['a', 'b', 'c'])
      mod.createCheckpoint(root, { checkpointId, prune: false });
    await assert.rejects(
      mod.createCheckpointAsync(root, {
        checkpointId: 'd',
        progress: (message: string) => {
          if (message.includes('copy:start')) rmSync(source);
        },
      }),
      { code: 'ENOENT' },
    );
    assert.equal(existsSync(join(root, '.session/manifests/d.json')), false);
    for (const name of siblings)
      assert.equal(
        readFileSync(join(root, '.session/checkpoints/d', name), 'utf8'),
        name.repeat(65536),
      );
    for (const id of ['a', 'b', 'c']) assert.equal(mod.verifyCheckpoint(root, id).status, 'INTACT');
  });
});

describe('Startup checkpoint phase boundaries', () => {
  const success: RunSyncResult = { stdout: '{}', stderr: '', status: 0, error: null, signal: null };

  it('captures a large close manifest without launching retention during creation', () => {
    const calls: string[][] = [];
    const result = runCheckpointCreation(ROOT, 'session-close-test', (_, args = [], options) => {
      calls.push(args);
      return runSync(
        process.execPath,
        ['-e', "process.stdout.write('x'.repeat(1238211))"],
        options,
      );
    });
    assert.deepEqual(calls, [['create', '--label', 'session-close-test', '--no-prune']]);
    assert.equal(result.ok, true, result.diagnostic);
    assert.equal(result.stdout.length, 1238211);
  });

  it('preserves a close checkpoint process error instead of reporting exit -1', () => {
    const result = runCheckpointCreation(ROOT, 'session-close-test', () => ({
      ...success,
      error: new Error('ENOBUFS'),
      status: null,
    }));
    assert.equal(result.ok, false);
    assert.match(result.diagnostic ?? '', /ENOBUFS/);
  });

  it('runs creation before retention with separate bounded native invocations', () => {
    const calls: Array<{ script: string; args: string[]; options: RunOptions }> = [];
    const result = runStartupCheckpoint(
      ROOT,
      'pre-session-start',
      (script, args = [], options = {}) => {
        calls.push({ script, args, options });
        return success;
      },
    );
    assert.equal(result.creation.ok, true);
    assert.equal(result.retention?.ok, true);
    assert.deepEqual(
      calls.map((call) => call.args),
      [
        ['create', '--label', 'pre-session-start', '--no-prune'],
        ['prune', '3'],
      ],
    );
    for (const call of calls) {
      assert.equal(call.script, join(ROOT, 'src/ops/checkpoint-manager.ts'));
      assert.equal(call.options.cwd, ROOT);
      assert.equal(call.options.timeout, call.args[0] === 'create' ? 90_000 : 30_000);
      assert.equal(call.options.maxBuffer, 16 * 1024 * 1024);
    }
  });

  for (const failure of [
    { name: 'nonzero exit', result: { ...success, status: 1, stderr: 'creation refused' } },
    { name: 'timeout', result: { ...success, status: null, error: new Error('ETIMEDOUT') } },
    { name: 'launcher exception', result: null },
  ]) {
    it(`does not prune after creation ${failure.name}`, () => {
      let calls = 0;
      const result = runStartupCheckpoint(ROOT, 'auto-session-start', () => {
        calls++;
        if (!failure.result) throw new Error('launcher failed');
        return failure.result;
      });
      assert.equal(calls, 1);
      assert.equal(result.creation.ok, false);
      assert.ok(result.creation.diagnostic);
      assert.equal(result.retention, null);
    });
  }

  for (const failure of [
    { name: 'nonzero exit', result: { ...success, status: 1, stderr: 'prune failed' } },
    { name: 'timeout', result: { ...success, status: null, error: new Error('ETIMEDOUT') } },
    {
      name: 'partial prune at exit zero',
      result: { ...success, stderr: '[CHECKPOINT] Failed to prune ckpt-old' },
    },
    { name: 'launcher exception', result: null },
  ]) {
    it(`preserves successful creation when retention reports ${failure.name}`, () => {
      let calls = 0;
      const result = runStartupCheckpoint(ROOT, 'auto-session-start', () => {
        if (++calls === 1) return { ...success, stdout: '{"checkpointId":"new"}' };
        if (!failure.result) throw new Error('launcher failed');
        return failure.result;
      });
      assert.equal(calls, 2);
      assert.equal(result.creation.ok, true);
      assert.equal(result.creation.stdout, '{"checkpointId":"new"}');
      assert.equal(result.retention?.ok, false);
      assert.ok(result.retention?.diagnostic);
    });
  }
});

describe('Checkpoint Manager', () => {
  it('checkpoints state without copying external repos or dated evidence archives', async () => {
    const mod = await import(SRC);
    const root = makeTempRoot();
    try {
      for (const file of [
        'session-current.json',
        'context-log/run/.state.json',
        'evolution/learning.json',
        'external-repos/vendor/source.ts',
        'evolution-2026-10-16/security/image.tar',
      ]) {
        const target = join(root, '.session', file);
        mkdirSync(join(target, '..'), { recursive: true });
        writeFileSync(target, 'preserve me');
      }
      const created = mod.createCheckpoint(root, { checkpointId: 'ckpt-scope' });
      assert.equal(created.count, 3);
      assert.equal(mod.verifyCheckpoint(root, created.checkpointId).status, 'INTACT');
      assert.equal(
        readFileSync(join(root, '.session/evolution-2026-10-16/security/image.tar'), 'utf8'),
        'preserve me',
      );
      assert.equal(
        readFileSync(join(root, '.session/external-repos/vendor/source.ts'), 'utf8'),
        'preserve me',
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('keeps user artifacts and context while leaving historical telemetry in place', async () => {
    const mod = await import(SRC);
    const root = makeTempRoot();
    try {
      const retained = [
        'session-current.json',
        'context-log/current/.state.json',
        'evolution/learning.json',
        'artifacts/finance/user-report.json',
        'artifacts/health/user-report.json',
      ];
      const telemetry = [
        'live-metrics/old-session.json',
        'contract-results/check-old.json',
        'health/db-health-old.json',
      ];
      for (const file of [...retained, ...telemetry]) {
        const target = join(root, '.session', file);
        mkdirSync(join(target, '..'), { recursive: true });
        writeFileSync(target, 'original');
      }
      const created = mod.createCheckpoint(root, { checkpointId: 'ckpt-state-only', prune: false });
      assert.deepEqual(
        created.files.map((file: { path: string }) => file.path.replaceAll('\\', '/')).sort(),
        retained.sort(),
      );
      assert.equal(mod.verifyCheckpoint(root, created.checkpointId).status, 'INTACT');
      for (const file of telemetry)
        assert.equal(readFileSync(join(root, '.session', file), 'utf8'), 'original');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('never replaces an existing checkpoint when the same ID is requested', async () => {
    const mod = await import(SRC);
    const root = makeTempRoot();
    try {
      writeFileSync(join(root, '.session/state.json'), 'first');
      mod.createCheckpoint(root, { checkpointId: 'ckpt-unique' });
      writeFileSync(join(root, '.session/state.json'), 'second');
      assert.throws(() => mod.createCheckpoint(root, { checkpointId: 'ckpt-unique' }));
      assert.equal(
        readFileSync(join(root, '.session/checkpoints/ckpt-unique/state.json'), 'utf8'),
        'first',
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('allows checkpoint verification without pruning previous recovery points', async () => {
    const mod = await import(SRC);
    const root = makeTempRoot();
    try {
      for (let index = 0; index < 5; index++) {
        mod.createCheckpoint(root, { checkpointId: `ckpt-retain-${index}`, prune: false });
      }
      assert.equal(mod.listCheckpoints(root).length, 5);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('reports creation phases while preserving recoverable contents and no-prune semantics', async () => {
    const mod = await import(SRC);
    const root = makeTempRoot();
    try {
      writeFileSync(join(root, '.session/state.json'), 'recover this');
      const phases: string[] = [];
      const created = mod.createCheckpoint(root, {
        prune: false,
        progress: (message: string) => phases.push(message),
      });
      assert.deepEqual(
        phases.map((message) => message.match(/^\[CHECKPOINT\] (\S+)/)?.[1]),
        [
          'reserve:start',
          'scan:start',
          'copy:start',
          'manifest:start',
          'prune:skipped',
          'complete',
        ],
      );
      assert.equal(mod.verifyCheckpoint(root, created.checkpointId).status, 'INTACT');
      assert.equal(
        readFileSync(
          join(root, '.session/checkpoints', created.checkpointId, 'state.json'),
          'utf8',
        ),
        'recover this',
      );
      assert.ok(phases.every((message) => /elapsedMs=\d+$/.test(message)));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('preserves siblings and nested contents in shared destination directories', async () => {
    const mod = await import(SRC);
    const root = makeTempRoot();
    try {
      for (const parent of ['', 'context/current', 'context/current/nested']) {
        const folder = join(root, '.session', parent);
        mkdirSync(folder, { recursive: true });
        for (let index = 0; index < 20; index++)
          writeFileSync(join(folder, `${index}.json`), JSON.stringify({ parent, index }));
      }
      const created = mod.createCheckpoint(root, { prune: false });
      assert.equal(created.count, 60);
      assert.equal(mod.verifyCheckpoint(root, created.checkpointId).status, 'INTACT');
      for (const file of created.files)
        assert.equal(
          readFileSync(join(root, '.session/checkpoints', created.checkpointId, file.path), 'utf8'),
          readFileSync(join(root, '.session', file.path), 'utf8'),
        );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('module exports the expected contract', async () => {
    const mod = await import(SRC);
    for (const fn of [
      'createCheckpoint',
      'listCheckpoints',
      'verifyCheckpoint',
      'restoreCheckpoint',
      'pruneCheckpoints',
    ]) {
      assert.equal(typeof (mod as any)[fn], 'function', `${fn} should be exported`);
    }
  });

  it('restores interrupted session files from an intact checkpoint', async () => {
    const mod = await import(SRC);
    const root = makeTempRoot();
    try {
      const statePath = join(root, '.session', 'session-current.json');
      writeFileSync(statePath, '{"status":"active","step":4}');
      mod.createCheckpoint(root, { checkpointId: 'ckpt-restore-001' });
      writeFileSync(statePath, '{"status":"corrupted"}');

      const restored = mod.restoreCheckpoint(root, 'ckpt-restore-001');
      assert.equal(restored.status, 'INTACT');
      assert.equal(restored.restored, 1);
      assert.equal(readFileSync(statePath, 'utf8'), '{"status":"active","step":4}');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('createCheckpoint creates the checkpoint directory under temp root', async () => {
    const mod = await import(SRC);
    const root = makeTempRoot();
    try {
      const manifest = mod.createCheckpoint(root, { checkpointId: 'ckpt-test-001' });
      assert.ok(manifest.checkpointId, 'manifest should have checkpointId');
      const ckptDir = join(root, '.session', 'checkpoints', 'ckpt-test-001');
      assert.ok(existsSync(ckptDir), 'checkpoint directory should exist');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('listCheckpoints returns an array (empty when none)', async () => {
    const mod = await import(SRC);
    const root = makeTempRoot();
    try {
      const list = mod.listCheckpoints(root);
      assert.ok(Array.isArray(list), 'list should be an array');
      assert.equal(list.length, 0, 'should be empty without checkpoints');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('createCheckpoint followed by listCheckpoints shows the checkpoint', async () => {
    const mod = await import(SRC);
    const root = makeTempRoot();
    try {
      mod.createCheckpoint(root, { checkpointId: 'ckpt-test-002' });
      const list = mod.listCheckpoints(root);
      assert.ok(
        list.some((c: any) => c.id === 'ckpt-test-002'),
        'checkpoint should appear in list',
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
