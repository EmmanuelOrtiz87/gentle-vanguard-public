import assert from 'node:assert/strict';
import test from 'node:test';
import { windsurfLinks } from '../../adapters/windsurf-links.js';

const source = 'skills/auto-delegation-router/SKILL.md';
const mirror = '.windsurf/plugins/auto-delegation-router';
test('resuelve desde la fuente y mantiene anclas, consultas y rutas relativas', () => {
  assert.equal(
    windsurfLinks('[a](references/code.md?q#x) [b](../../AGENTS.md)', source, mirror),
    '[a](../../../skills/auto-delegation-router/references/code.md?q#x) [b](../../../AGENTS.md)',
  );
});
test('preserva ejemplos, enlaces externos, ausentes y exportaciones independientes', () => {
  const body = [
    '[a](https://example.org) [b](inexistente.md) [c](#ancla)',
    '`[d](SKILL.md)`',
    '~~~md',
    '[e](SKILL.md)',
    '~~~',
  ].join('\n');
  assert.equal(windsurfLinks(body, source, mirror), body);
  assert.equal(windsurfLinks('[a](SKILL.md)', source, 'out'), '[a](SKILL.md)');
});
