import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import catalog from '../../config/alexandria-area-catalog.json';
import receipt from '../../docs/alexandria/khorall/reviews/2026-11-26-presentation-scope/scope.json';
import { coverageFor } from '../../src/atlassian/reports/ott-confluence/area-coverage.js';

test('el catálogo conserva las identidades y la visibilidad del recibo', () => {
  const expected = [
    ...receipt.retained.flatMap(({ name, areas }) =>
      areas.map(({ area, id }) => ({ system: name, area, id, visible: true })),
    ),
    ...receipt.deferred.map(({ system, area, id }) => ({ system, area, id, visible: false })),
  ];
  assert.deepEqual(catalog.entries, expected);
  assert.equal(new Set(expected.map((row) => row.id)).size, 29);
});

test('las 43 filas conservan el resultado completo anterior a la separación', () => {
  const rows = ['Buyflow / Buyflow 2.0', 'Selfcare / Selfcare 2.0', 'Kuiper', 'Otro'].flatMap(
    (key) => coverageFor({ key, hits: [], back: [] }),
  );
  assert.equal(rows.length, 43);
  assert.equal(rows.filter((row) => row.ficheId).length, 29);
  assert.equal(
    createHash('sha256').update(JSON.stringify(rows)).digest('hex'),
    '29dd5e6317613b36487da679ca668566824e3cdde5776fe1a96775f0890107d0',
  );
});
