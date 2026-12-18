import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { permittedLocalTarget, requireLocalOllama } from '../../src/ml/local-probe-policy.ts';
import { summaryContent } from '../../src/knowledge/summary-content.ts';
import { canApply } from '../../src/ops/engram-judge-semantic.ts';

test('Sondas automáticas limitadas a endpoints locales conocidos', () => {
  assert.ok(permittedLocalTarget('lm-studio', 'http://127.0.0.1:1234/v1'));
  assert.ok(permittedLocalTarget('ollama', 'http://127.0.0.1:11434/v1/'));
  for (const url of [
    'https://remote.invalid',
    'http://127.0.0.1:1234@remote.invalid/v1',
    'http://0.0.0.0:1234/v1',
    'http://127.0.0.1:1234/proxy',
    'http://127.0.0.1:9999/v1',
    'http://127.0.0.1:1234/v1?x=1',
    'invalid',
  ])
    assert.equal(permittedLocalTarget('lm-studio', url), false);
  assert.equal(permittedLocalTarget('other', 'http://127.0.0.1:1234/v1'), false);
});
test('Autostart local y actualización disponible solo informativa', () => {
  const config = JSON.parse(readFileSync('config/session-autostart.config.json', 'utf8'));
  const steps = new Map<string, { args: string; allowExitCodes?: number[] }>();
  JSON.stringify(config, (_, v) => {
    if (v?.id) steps.set(v.id, v);
    return v;
  });
  for (const id of ['model-inference-probe', 'model-health-probe', 'agent-operability']) {
    const args = steps.get(id)!.args;
    assert.match(args, /--local-only/);
    assert.doesNotMatch(args, /--allow-remote|--registry/);
  }
  assert.equal(steps.get('engram-auto-update')!.args, '--check-only');
  assert.deepEqual(steps.get('engram-auto-update')!.allowExitCodes, [1]);
});
test('Solo fechas generadas quedan fuera de la comparación', () => {
  const render = (date: string) =>
    '---\ncreated: ' +
    date +
    '\ntags: [session, #x]\nsession_id: x\n---\n\n# Session Summary: x\n\n**Generated**: ' +
    date +
    '\n\n**Generated**: body';
  assert.equal(
    summaryContent(render('hoy')),
    summaryContent(render('ayer').replaceAll('\n', '\r\n')),
  );
  assert.notEqual(
    summaryContent(render('hoy')),
    summaryContent(render('hoy').replace('body', 'texto')),
  );
});
test('Se retienen las decisiones sensibles o de baja confianza', () => {
  const verdict = { relation: 'related' as const, confidence: 0.9, reason: 'dato' };
  assert.ok(canApply(verdict, 0.75));
  assert.ok(!canApply({ ...verdict, confidence: 0.6 }, 0.5));
  for (const relation of ['conflicts_with', 'supersedes'] as const)
    assert.ok(!canApply({ ...verdict, relation }, 0.75));
});

test('Ollama rechaza modelos remotos detrás de loopback y metadatos incompletos', async () => {
  const details = { parameter_size: '7B' };
  for (const info of [
    { remote_host: 'example.invalid', details },
    { remote_model: 'cloud', details },
    {},
  ]) {
    await assert.rejects(requireLocalOllama('model', async () => Response.json(info)));
  }
  await requireLocalOllama('local', async (url, opts) => {
    assert.equal(url, 'http://127.0.0.1:11434/api/show');
    assert.equal(opts?.redirect, 'error');
    return Response.json({ details });
  });
});
