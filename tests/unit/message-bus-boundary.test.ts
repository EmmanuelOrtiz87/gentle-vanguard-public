import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runNpxTsxSync } from '../../src/core/run-command.js';

const cli = resolve('src/orchestration/agent-message-bus.ts');
const root = mkdtempSync(join(tmpdir(), 'gv-mail-'));
after(() => rmSync(root, { recursive: true, force: true, maxRetries: 6 }));
const dir = join(root, '.event-bus', 'agent-mailboxes');
const mailbox = join(dir, 'mailbox-worker.json');
const request = { from: 'team-orchestrator', to: 'worker', subject: 'ping', payload: {} };
const run = (...args: string[]) => runNpxTsxSync(cli, args, { cwd: root, timeout: 10000 });
async function isolatedBus() {
  const prior = process.cwd();
  try {
    process.chdir(root);
    return await import('../../src/orchestration/agent-message-bus.js');
  } finally {
    process.chdir(prior);
  }
}
const bus = await isolatedBus();

test('IDs inválidos de origen y destino fallan antes de crear el bus', () => {
  for (const agent of [
    '',
    ' ',
    'dos palabras',
    'equipo/sub',
    'equipo\\sub',
    'a:stream',
    '.',
    '..',
  ]) {
    assert.throws(() => bus.busSend({ ...request, from: agent }));
    assert.throws(() => bus.busSend({ ...request, to: agent }));
    assert.throws(() => bus.busPoll(agent));
  }
  assert.notEqual(run('--action', 'poll', '--recipient', 'bad name').status, 0);
  assert.equal(existsSync(join(root, '.event-bus')), false);
});

test('una unión de directorios no se atraviesa', () => {
  const other = join(root, 'synthetic');
  mkdirSync(other);
  const parent = join(root, '.event-bus');
  symlinkSync(other, parent, 'junction');
  try {
    assert.throws(() => bus.busSend(request));
    assert.equal(existsSync(join(other, 'agent-mailboxes')), false);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});

test('se rechazan buzones y logs enlazados incluso al listar y responder', () => {
  mkdirSync(dir, { recursive: true });
  const target = join(root, 'sample.json');
  const content = JSON.stringify({ agent: 'worker', messages: [], lastPoll: null });
  writeFileSync(target, content);
  for (const path of [mailbox, join(root, '.event-bus', 'agent-messages.jsonl')]) {
    linkSync(target, path);
    try {
      assert.throws(() => bus.busSend(request));
      assert.notEqual(run('--action', 'status').status, 0);
      assert.equal(readFileSync(target, 'utf8'), content);
      if (path === mailbox) {
        assert.throws(() =>
          bus.busReply({
            from: 'worker',
            original: { ...request, sender: 'other' } as never,
            payload: null,
          }),
        );
        assert.equal(existsSync(join(dir, 'mailbox-other.json')), false);
      } else assert.equal(existsSync(mailbox), false);
    } finally {
      rmSync(path);
    }
  }
});

test('purgar requiere destinatario y filtro inequívoco, el resto se conserva', () => {
  const first = bus.busSend(request);
  const second = bus.busSend(request);
  for (const params of [
    [],
    ['--recipient', 'worker'],
    ['--recipient', 'worker', '--subject'],
    ['--recipient', 'worker', '--messageId', first.id, '--subject', 'ping'],
  ]) {
    assert.notEqual(run('--action', 'purge', ...params).status, 0);
    assert.equal(bus.busPoll('worker').length, 2);
  }
  assert.equal(
    run('--action', 'purge', '--recipient', 'worker', '--messageId', first.id).status,
    0,
  );
  assert.deepEqual(
    bus.busPoll('worker').map((m) => m.id),
    [second.id],
  );
  assert.equal(
    bus.busBroadcast({ from: request.from, subject: 'ok', payload: {} }).recipient,
    'broadcast',
  );
});

test('un buzón corrupto nunca se sustituye por otro vacío', () => {
  writeFileSync(mailbox, '{');
  assert.throws(() => bus.busSend(request));
  assert.equal(readFileSync(mailbox, 'utf8'), '{');
});
