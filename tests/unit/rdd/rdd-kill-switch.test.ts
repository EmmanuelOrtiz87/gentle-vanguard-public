import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

test('RDD kill switch tracks disable, enable and repeated cycles in an isolated workspace', async () => {
  // The module binds its flag and audit log to process.cwd() at import time.
  const previousCwd = process.cwd();
  const sandbox = mkdtempSync(join(tmpdir(), 'gv-rdd-kill-switch-'));
  try {
    process.chdir(sandbox);
    const { isDisabled, disable, enable, status, getDisableHistory } =
      await import('../../../src/rdd/rdd-kill-switch.ts');
    assert.equal(isDisabled(), false);
    disable('Emergency hotfix');
    assert.equal(isDisabled(), true);
    const disabled = status();
    assert.equal(disabled.disabled, true);
    assert.ok(disabled.info);
    assert.equal(disabled.info.reason, 'Emergency hotfix');

    enable();
    assert.equal(isDisabled(), false);
    assert.equal(status().disabled, false);
    assert.deepEqual(
      getDisableHistory(10).map((event) => event.action),
      ['disable', 'enable'],
    );

    disable('Test 1');
    enable();
    disable('Test 2');
    enable();
    assert.equal(getDisableHistory(10).length, 6);
  } finally {
    process.chdir(previousCwd);
    rmSync(sandbox, { recursive: true, force: true });
  }
});
