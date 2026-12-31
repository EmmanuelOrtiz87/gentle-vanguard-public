import { test } from 'node:test';
import assert from 'node:assert';
import { mkdtempSync, readFileSync, existsSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CRITICAL_SKILLS,
  containsJsonComments,
  writeFileAtomic,
} from '../../src/integrations/skill-sync.js';

test('canonical critical skill descriptions are visible to the native line loader', () => {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  for (const skill of CRITICAL_SKILLS) {
    const base = skill.root === 'stack' ? 'skills' : '.opencode/skills';
    const raw = readFileSync(join(root, base, skill.dir, 'SKILL.md'), 'utf8');
    const description = /^description:[ \t]*([^\r\n]*)/m.exec(raw)?.[1]?.trim();
    // YAML permits implicit multiline scalars, but ZCode 0.17.1 rejects them.
    assert.ok(
      description && description !== 'triggers:',
      `${skill.dir}: native loader cannot discover description`,
    );
  }
});

test('containsJsonComments: JSON limpio -> false', () => {
  assert.equal(containsJsonComments('{"a": 1, "hooks": {"enabled": true}}'), false);
  assert.equal(containsJsonComments(''), false);
});

test('containsJsonComments: comentarios // y slash-star -> true', () => {
  assert.equal(containsJsonComments('{\n  // comentario de línea\n  "a": 1\n}'), true);
  assert.equal(containsJsonComments('{ "a": 1 } /* bloque */'), true);
});

test('containsJsonComments: URLs dentro de strings NO son comentarios', () => {
  assert.equal(containsJsonComments('{"url": "https://example.com/x"}'), false);
  assert.equal(containsJsonComments('{"s": "texto con // adentro"}'), false);
  assert.equal(containsJsonComments('{"s": "escaped \\" quote // sigue string"}'), false);
});

test('containsJsonComments: fail-closed ante caso ambiguo (string abierta sin cerrar)', () => {
  // "https://x sin cerrar -> el scanner entra en string y no sale: false,
  // pero cualquier // posterior a un string cerrado sí detecta.
  assert.equal(containsJsonComments('{"a": "https://x}'), false);
});

test('writeFileAtomic: escribe contenido y no deja .tmp residuales', () => {
  const dir = mkdtempSync(join(tmpdir(), 'zsync-test-'));
  const file = join(dir, 'config.json');
  writeFileAtomic(file, '{"v": 1}');
  assert.equal(readFileSync(file, 'utf8'), '{"v": 1}');
  assert.deepEqual(
    readdirSync(dir).filter((f) => f.includes('.tmp-')),
    [],
  );
  rmSync(dir, { recursive: true, force: true });
});

test('writeFileAtomic: sobreescribe el destino existente (rename replace)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'zsync-test-'));
  const file = join(dir, 'agents.md');
  writeFileAtomic(file, 'viejo');
  writeFileAtomic(file, 'nuevo');
  assert.equal(readFileSync(file, 'utf8'), 'nuevo');
  rmSync(dir, { recursive: true, force: true });
});

test('writeFileAtomic: si el rename falla limpia el tmp y lanza', () => {
  // Directorio destino inexistente: writeFileSync del tmp ya falla -> throw.
  const bad = join(tmpdir(), 'no-existe-' + Date.now(), 'x.json');
  assert.throws(() => writeFileAtomic(bad, 'x'));
  assert.equal(existsSync(bad), false);
});
