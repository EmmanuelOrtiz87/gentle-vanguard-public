import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { runNpxTsxSync } from '../../src/core/run-command.js';

for (const [name, output, status] of [
  ['acepta el límite e ignora owners', '{"issues":[{"exports":[1],"owners":[1]}]}', 0],
  ['bloquea el crecimiento', '{"issues":[{"exports":[1,2]}]}', 1],
  ['rechaza un informe truncado', '{', 2],
  ['detecta el ejecutable ausente', null, 2],
] as const) {
  test(`Knip local en ruta con espacios — ${name}`, (t) => {
    const cwd = mkdtempSync(join(tmpdir(), 'gv knip '));
    t.after(() => rmSync(cwd, { recursive: true, force: true }));
    const baseline = join(cwd, '.deadcode-baseline.txt');
    writeFileSync(baseline, 'total=1\n');
    if (output !== null) {
      const bin = join(cwd, 'node_modules', 'knip', 'bin');
      mkdirSync(bin, { recursive: true });
      writeFileSync(
        join(bin, 'knip.js'),
        `if (process.argv.slice(2).join(' ') !== '--reporter json') process.exit(3);
         console.log(${JSON.stringify(output)}); process.exitCode = 1;`,
      );
    }
    const result = runNpxTsxSync(resolve('src/ops/deadcode-ratchet.ts'), [], { cwd });
    assert.equal(result.status, status, result.stderr);
    if (output === null) assert.match(result.stderr, /knip\.js/);
    if (status === 1) assert.match(result.stderr, /BLOQUEADO/);
    assert.equal(readFileSync(baseline, 'utf8'), 'total=1\n');
  });
}
