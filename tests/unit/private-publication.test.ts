import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { load } from 'js-yaml';

for (const name of ['sync-public', 'sync-product-public']) {
  test(`${name} only publishes on explicit dispatch`, () => {
    const file = new URL(`../../.github/workflows/${name}.yml`, import.meta.url);
    const workflow = load(readFileSync(file, 'utf8')) as { on: Record<string, unknown> };
    assert.deepEqual(Object.keys(workflow.on), ['workflow_dispatch']);
  });
}
