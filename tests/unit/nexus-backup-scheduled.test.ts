import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { runScheduledBackup } from '../../src/ops/nexus-backup-scheduled.ts';

const id = 'gentle-vanguard_2026-01-01_10-00-00.db';
const sha256 = 'a'.repeat(64);
const receipt = JSON.stringify({ rehearsed: id, sha256 });

test('scheduled Nexus backup reports success only when backup and retention both succeed', () => {
  const calls: string[][] = [];
  const messages: string[] = [];
  const status = runScheduledBackup(
    'C:\\workspace',
    (_command, args = []) => {
      calls.push(args);
      return { status: 0, stderr: '', stdout: receipt, error: null, signal: null };
    },
    (message) => messages.push(message),
  );

  assert.equal(status, 0);
  assert.deepEqual(calls, [
    [
      '--import',
      'tsx',
      join('C:\\workspace', 'scripts', 'database', 'db-backup.ts'),
      'backup',
      '--rehearse',
    ],
    [
      '--import',
      'tsx',
      join('C:\\workspace', 'scripts', 'database', 'db-backup.ts'),
      'prune',
      '--keep',
      '14',
      '--rehearsed',
      id,
      sha256,
    ],
  ]);
  assert.deepEqual(messages, ['backup: OK', 'rehearsal: OK ' + id, 'prune: OK (keep 14)']);
});

test('scheduled Nexus backup never prunes after backup or rehearsal fails', () => {
  const calls: string[][] = [];
  const messages: string[] = [];
  const status = runScheduledBackup(
    'C:\\workspace',
    (_command, args = []) => {
      calls.push(args);
      return {
        status: args.includes('backup') ? 1 : 0,
        stderr: args.includes('backup') ? 'disk unavailable' : '',
        stdout: '',
        error: null,
        signal: null,
      };
    },
    (message) => messages.push(message),
  );

  assert.equal(status, 1);
  assert.equal(calls.length, 1);
  assert.match(messages[0], /backup: FAIL.*disk unavailable/);
  assert.match(messages[1], /prune: SKIP/);
});

test('a zero exit without a valid Nexus rehearsal receipt cannot authorize pruning', () => {
  for (const stdout of [
    '',
    '{}',
    JSON.stringify({ rehearsed: id }),
    JSON.stringify({ rehearsed: 'other.db', sha256 }),
  ]) {
    const calls: string[][] = [];
    assert.equal(
      runScheduledBackup(
        'fixture',
        (_command, args = []) => {
          calls.push(args);
          return { status: 0, stdout, stderr: '', error: null, signal: null };
        },
        () => {},
      ),
      1,
    );
    assert.equal(calls.length, 1);
  }
});

test('scheduled Nexus backup reports failure when retention fails', () => {
  const messages: string[] = [];
  const status = runScheduledBackup(
    'C:\\workspace',
    (_command, args = []) => ({
      status: args.includes('prune') ? 2 : 0,
      stderr: args.includes('prune') ? 'retention failed' : '',
      stdout: receipt,
      error: null,
      signal: null,
    }),
    (message) => messages.push(message),
  );

  assert.equal(status, 1);
  assert.deepEqual(messages, [
    'backup: OK',
    'rehearsal: OK ' + id,
    'prune: FAIL (exit 2) retention failed',
  ]);
});

test('scheduled Nexus backup reports exceptions as failure', () => {
  const messages: string[] = [];
  const status = runScheduledBackup(
    'C:\\workspace',
    () => {
      throw new Error('sqlite3 could not start');
    },
    (message) => messages.push(message),
  );

  assert.equal(status, 1);
  assert.equal(messages.length, 2);
  assert.match(messages[0], /backup: FAIL.*sqlite3 could not start/);
  assert.match(messages[1], /prune: SKIP/);
});
