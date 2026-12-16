import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { verifyCalls } from '../../src/tools/codegraph-verify-calls.js';

test('verifies the declaration behind static and awaited imports, excluding unrelated calls', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'gv-calls-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const write = (file: string, source: string) => writeFileSync(join(dir, file), source);
  write('target.ts', 'export function inspect() {}');
  write(
    'a.ts',
    `import {inspect as run} from './target.js';
run();
function shadow(run:()=>void){run()}`,
  );
  write(
    'b.ts',
    `async function verify(){
 const {inspect}=await import('./target.js');
 inspect();
}`,
  );
  write(
    'c.ts',
    `function inspect() {} inspect(); // inspect()
const label='inspect()';`,
  );
  const report = verifyCalls('target.ts', 'inspect', ['a.ts', 'b.ts', 'c.ts', 'b.ts'], dir);
  assert.equal(report.exhaustive, false);
  assert.equal(report.filesChecked, 4);
  assert.deepEqual(report.calls, [
    { file: 'a.ts', line: 2 },
    { file: 'b.ts', line: 3 },
  ]);
  assert.throws(() => verifyCalls('target.ts', 'missing', [], dir), /exportada/);
  write('bad.ts', 'function broken(');
  assert.throws(() => verifyCalls('target.ts', 'inspect', ['bad.ts'], dir), /sintaxis/);
  assert.throws(() => verifyCalls('target.ts', 'inspect', [resolveOutside()], dir), /proyecto/);
});
function resolveOutside() {
  return join(process.cwd(), 'src', 'tools', 'mcp-suggest.ts');
}
