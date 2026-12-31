import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import * as core from '../../src/core/run-command.ts';
import * as dashboard from '../../apps/web-dashboard/server/lib/run-command.ts';

for (const [name, api] of Object.entries({ core, dashboard })) {
  for (const mode of ['run', 'runSync'] as const) {
    test(`${name} ${mode}: Windows shims, no real processes`, (t) => {
      const dir = mkdtempSync(join(tmpdir(), 'gv windows shims '));
      const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
      const calls: [string, string[], childProcess.SpawnOptions][] = [];
      const fake = (exe: string, args: string[], opts: childProcess.SpawnOptions) => {
        calls.push([exe, args, opts]);
        return { status: 0, stdout: '', stderr: '' };
      };
      t.after(() => {
        Object.defineProperty(process, 'platform', platform);
        t.mock.restoreAll();
        syncBuiltinESMExports();
        rmSync(dir, { recursive: true, force: true });
      });
      t.mock.method(childProcess, 'spawnSync', fake);
      t.mock.method(childProcess, 'spawn', fake);
      syncBuiltinESMExports();
      Object.defineProperty(process, 'platform', { value: 'win32' });
      const invoke = (cmd: string, args: string[]) =>
        api[mode](cmd, args, { env: { PATH: dir, PATHEXT: '.exe;.cmd;.bat' } });
      const args = ['run', 'one argument', 'a&b', '%text%', 'quote"', ''];
      for (const [tool, entry] of [
        ['npm', 'npm/bin/npm-cli.js'],
        ['npx', 'npm/bin/npx-cli.js'],
        ['pnpm', 'pnpm/bin/pnpm.cjs'],
        ['pnpx', 'corepack/dist/pnpx.js'],
      ]) {
        const js = join(dir, 'node_modules', entry);
        mkdirSync(dirname(js), { recursive: true });
        writeFileSync(js, '');
        const shim = join(dir, tool + '.cmd');
        writeFileSync(shim, '');
        for (const command of [tool, shim]) {
          invoke(command, args);
          const [exe, argv, opts] = calls.pop()!;
          assert.equal(exe, process.execPath);
          assert.deepEqual(argv, [js, ...args]);
          assert.equal(opts.shell, false);
          assert.equal(opts.windowsHide, true);
        }
      }
      for (const extension of ['cmd', 'bat']) {
        const script = join(dir, 'custom.' + extension);
        writeFileSync(script, '');
        invoke(script, ['--flag', 'safe name']);
        const [, argv, opts] = calls.pop()!;
        assert.equal(opts.windowsHide, true);
        assert.equal(opts.shell, false);
        assert.equal(opts.windowsVerbatimArguments, true);
        assert.deepEqual(argv, ['/d', '/s', '/v:off', '/c', `""${script}" --flag "safe name""`]);
        for (const [command, argv] of [
          [join(dir, 'invalid&name.' + extension), []],
          ...Array.from('&|<>^%!"()\r\n\0', (c) => [script, ['text' + c]]),
        ] as [string, string[]][]) {
          if (mode === 'run') assert.throws(() => invoke(command, argv), /Windows/);
          else {
            const r = api.runSync(command, argv);
            assert.equal(r.status, null);
            assert.match(r.error?.message ?? '', /Windows/);
          }
          assert.equal(calls.length, 0);
        }
      }
      invoke('native.exe', args);
      const [exe, argv, opts] = calls.pop()!;
      assert.equal(exe, 'native.exe');
      assert.deepEqual(argv, args);
      assert.equal(opts.shell, false);
      assert.equal(calls.length, 0);
    });
  }
}
