import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { checkClient } from '../../src/ops/docs-consistency.js';

const quote = {
  currency: 'ARS',
  modules: [{ ars: 600 }, { ars: 400 }],
  individual_total: 1000,
  discount_rate: 0.1,
  discount_ars: 100,
  pack_total: 900,
  conditions: { fixed_ars: true, payment_rates: [0.5, 0.5], ip_option_rate: 0.4 },
  milestones_ars: [450, 450],
  ip_option_ars: 360,
};
const markdown = `| Inicio | ARS 600 |
| Diseño | ARS 400 |
| Total individual | ARS 1.000 |
Descuento del 10%, equivalente a ARS 100. El total del conjunto es ARS 900.
- 50%: ARS 450, diseño
- 50%: ARS 450, entrega
Opción por ARS 360 adicionales, equivalente al 40%, con un total de honorarios de ARS 1.260.`;
const json = '09-reportes/presupuesto-cliente-ars.json';
const doc = '01-propuesta/presupuesto-cliente-ars.md';
const plan = '02-plan-de-trabajo/plan-de-trabajo.md';

function evaluate(changes: Record<string, string | null> = {}) {
  const root = mkdtempSync(join(tmpdir(), 'gv-docs-ars-'));
  try {
    for (const [path, body] of Object.entries({
      [json]: JSON.stringify(quote),
      [doc]: markdown,
      [plan]: 'Plan de trabajo',
      ...changes,
    })) {
      if (body === null) continue;
      const target = join(root, 'client', path);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, body);
    }
    return checkClient('client', root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test('presupuesto ARS autónomo con plan y pagos coherentes', () => {
  const result = evaluate();
  assert.ok(result.ok, result.messages.join('\n'));
  assert.ok(result.messages.some((line) => line.startsWith('OK') && line.includes('ARS')));
});
test('exige fuente, documento, plan y datos válidos', () => {
  for (const key of [json, doc, plan]) assert.equal(evaluate({ [key]: null }).ok, false);
  assert.equal(evaluate({ [json]: '{' }).ok, false);
  for (const change of [
    { currency: 'USD' },
    { modules: [] },
    { individual_total: 999 },
    { discount_rate: 0.2 },
    { discount_ars: 99 },
    { pack_total: 901 },
    { milestones_ars: [449, 451] },
    { milestones_ars: [450] },
    { ip_option_ars: 359 },
    { conditions: { ...quote.conditions, fixed_ars: false } },
    { conditions: { ...quote.conditions, payment_rates: [0.5, 0.4] } },
  ])
    assert.equal(evaluate({ [json]: JSON.stringify({ ...quote, ...change }) }).ok, false);
});
test('detecta cambios de importes, moneda y porcentajes en el documento', () => {
  for (const word of [
    '600',
    '1.000',
    '10%',
    '100.',
    '900',
    '50%',
    '450',
    '360',
    '40%',
    '1.260',
    'ARS',
  ]) {
    assert.equal(
      evaluate({ [doc]: markdown.replace(word, word === 'ARS' ? 'USD' : '999') }).ok,
      false,
      word,
    );
  }
  assert.equal(evaluate({ [plan]: 'Pago en USD' }).ok, false);
  assert.equal(evaluate({ [plan]: 'Pago según dólar oficial' }).ok, false);
  assert.equal(evaluate({ [doc]: markdown + '\n- 10%: ARS 90, extra' }).ok, false);
  assert.equal(evaluate({ [doc]: markdown.replace('1.260.', '1.260.000.') }).ok, false);
});
test('el presupuesto no exime de controles a un paquete comercial incompleto', () => {
  for (const file of [
    '01-propuesta/propuesta-proyecto.md',
    '06-anexos/contrato-servicios.md',
    '06-anexos/addendum.md',
    '07-pitch/pitch-cliente-data.json',
    '08-kickoff/kickoff-data.json',
  ]) {
    assert.equal(evaluate({ [file]: '{}' }).ok, false, file);
  }
  assert.equal(evaluate({ [doc]: null, [json]: null }).ok, false);
});
