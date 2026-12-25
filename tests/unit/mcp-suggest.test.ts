/**
 * mcp-suggest.test.ts — el mapa de demanda MCP.
 *
 * Los tres invariantes que protege:
 *   1. una intencion declara un servidor que el stack PUEDE lanzar (el mapa no
 *      puede prometer una capacidad inalcanzable);
 *   2. toda capacidad declarada en la politica tiene intencion (una
 *      capacidad sin intencion es capacidad no descubrible);
 *   3. el match es por token completo: `rea` no puede matchear dentro de
 *      `react` (medido: "leer la documentacion de react" puntuaba 10 para rea
 *      y ganaba sobre context7).
 */
import { itPrivate } from './workspace-scope.js';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { recordCall } from '../../src/tools/mcp-call.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  checkDemandMap,
  compareCatalog,
  catalogEvidence,
  bridgeReadings,
  lastReadings,
  loadDemandMap,
  normalize,
  scoreIntent,
  suggest,
} from '../../src/tools/mcp-suggest.js';

function tempRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), 'mcp-suggest-'));
  mkdirSync(join(dir, 'config'), { recursive: true });
  return dir;
}

describe('mapa de demanda MCP', () => {
  it('cuenta una vez cada operación instalada, separando fallos y evidencia ausente', () => {
    const receipt = {
      at: '2026-12-15T00:00:00.000Z',
      tool: 'a',
      source: 'direct' as const,
      ok: true,
    };
    const calls: Awaited<ReturnType<typeof bridgeReadings>> = new Map();
    for (const [key, value] of [
      ['mcp__demo__a', receipt],
      ['mcp__demo__b', { ...receipt, tool: 'b', source: 'cache' as const }],
      ['mcp__demo__c', { ...receipt, tool: 'c', source: 'unknown' as const }],
      ['mcp__demo__d', { ...receipt, tool: 'd', ok: false }],
      ['mcp__other__e', { ...receipt, tool: 'e' }],
      ['mcp__demo__retired', { ...receipt, tool: 'retired' }],
    ] as const)
      calls.set(key, value);
    assert.equal(catalogEvidence('demo', undefined, calls), null);
    assert.equal(catalogEvidence('demo', ['a'], undefined), null);
    assert.deepEqual(catalogEvidence('demo', ['a', 'a', 'b', 'c', 'd', 'e'], calls), {
      direct: 1,
      cache: 1,
      unknown: 1,
      error: 1,
      unobserved: 1,
    });
  });
  it('distingue una operación ausente de una enumeración incompleta y de una sonda distinta', () => {
    const intent = {
      ...loadDemandMap().intents[0],
      tools: ['uno', 'dos'],
      probe: { tool: 'salud' },
    };
    assert.equal(compareCatalog(intent).missing, null);
    assert.equal(compareCatalog(intent).probeListed, null);
    assert.deepEqual(compareCatalog(intent, ['uno', 'salud']).missing, ['dos']);
    assert.equal(compareCatalog(intent, ['uno', 'dos']).probeListed, false);
    assert.deepEqual(compareCatalog(intent, ['dos', 'uno', 'salud']).missing, []);
  });
  itPrivate('distingue operación y origen sin revelar datos del proveedor', async () => {
    const root = tempRoot();
    const path = join(root, '.runtime', 'mcp-calls.jsonl');
    const map = loadDemandMap().intents;
    assert.equal((await bridgeReadings(map, root)).size, 0);
    const save = (day: number, tool: string, extra: Record<string, unknown> = {}) =>
      recordCall(
        {
          at: new Date(Date.UTC(2026, 0, day)).toISOString(),
          server: 'stack',
          tool: 'mcp__stack__' + tool,
          ok: true,
          isError: false,
          ms: 0,
          ...extra,
        },
        path,
      );
    save(2, 'stack_info', { fromCache: true });
    save(1, 'stack_info', { fromCache: false });
    save(3, 'stack_apps_list', { fromCache: false, isError: true });
    save(4, 'stack_git_status');
    save(6, 'stack_apps_list', { server: 'otro' });
    save(7, 'stack_info', { at: 'hoy' });
    save(8, 'privado');
    save(10, 'stack_info');
    appendFileSync(path, 'null\n{"content":"privado"}\n{');
    const rows = await bridgeReadings(map, root, Date.UTC(2026, 0, 9));
    assert.equal(rows.size, 3);
    assert.deepEqual(rows.get('mcp__stack__stack_info'), {
      tool: 'stack_info',
      at: '2026-01-02T00:00:00.000Z',
      ok: true,
      source: 'cache',
    });
    assert.equal(rows.get('mcp__stack__stack_apps_list')?.source, 'direct');
    assert.equal(rows.get('mcp__stack__stack_apps_list')?.ok, false);
    assert.equal(rows.get('mcp__stack__stack_git_status')?.source, 'unknown');
    assert.doesNotMatch(JSON.stringify([...rows]), /privado/);
  });
  itPrivate('combina sondas por intención, servidor y herramienta sin exponer datos', () => {
    const root = tempRoot();
    const dir = join(root, '.runtime', 'mcp-operability');
    mkdirSync(dir, { recursive: true });
    const [a, b] = loadDemandMap().intents;
    assert.ok(a?.probe && b?.probe);
    assert.equal(lastReadings([a, b], root).size, 0);
    const row = (i: typeof a) => ({
      id: i.id,
      server: i.server,
      tool: i.probe!.tool,
      status: 'ok',
      attempts: 1,
      ms: 5,
      evidence: 'privado',
      error: 'privado',
    });
    function save(year: number, outcomes: unknown[]) {
      const generatedAt = new Date(Date.UTC(year, 0)).toISOString();
      writeFileSync(
        join(dir, 'operability-' + generatedAt.replace(/[:.]/g, '-') + '.json'),
        JSON.stringify({ generatedAt, outcomes }),
      );
    }
    save(2021, [row(a), { ...row(b), sources: ['cache'] }]);
    save(2022, [{ ...row(a), status: 'timeout', attempts: 2 }]);
    save(2023, [{ ...row(a), tool: 'otro' }, { ...row(b), server: 'otro' }, null]);
    save(2024, [row(a)]);
    writeFileSync(join(dir, 'operability-2023-12-01T00-00-00-000Z.json'), '{');
    const read = lastReadings([a, b], root, Date.UTC(2023, 11, 30));
    assert.deepEqual(read.get(a.id), {
      generatedAt: '2022-01-01T00:00:00.000Z',
      tool: a.probe.tool,
      status: 'timeout',
      attempts: 2,
      ms: 5,
    });
    assert.equal(read.get(b.id)?.status, 'ok');
    assert.deepEqual(read.get(b.id)?.sources, ['cache']);
    save(2024, [
      { ...row(a), attempts: 2, sources: ['direct', 'cache'] },
      { ...row(b), sources: ['privado'] },
    ]);
    const latest = lastReadings([a, b], root, Date.UTC(2025, 0));
    assert.deepEqual(latest.get(a.id)?.sources, ['direct', 'cache']);
    assert.equal(latest.get(b.id)?.sources, undefined);
    assert.doesNotMatch(JSON.stringify([...read]), /privado/);
  });
  itPrivate('el mapa declara una intencion por capacidad de la politica', () => {
    const result = checkDemandMap();
    assert.ok(result.ok, `invariantes rotos:\n${result.problems.join('\n')}`);
    assert.ok(result.intents >= 10, 'el mapa cubre las capacidades del stack');
  });

  itPrivate('toda intencion apunta a un servidor lanzable', () => {
    const map = loadDemandMap();
    for (const intent of map.intents) {
      const suggestions = suggest(intent.server);
      const found = suggestions.find((s) => s.server === intent.server);
      assert.ok(found, `la intencion ${intent.id} no resuelve su propio servidor`);
      assert.notEqual(found?.mode, 'no-resoluble', `${intent.server} no es lanzable`);
    }
  });

  it('detecta una intencion que el stack no puede lanzar', () => {
    const root = tempRoot();
    try {
      writeFileSync(
        join(root, 'config', 'mcp-demand-map.json'),
        JSON.stringify({
          version: '1.0.0',
          description: 'test',
          intents: [
            {
              id: 'fantasma',
              task: 'capacidad inexistente',
              keywords: ['fantasma'],
              server: 'no-existe-este-servidor',
              tools: ['nada'],
              preloaded: false,
            },
          ],
        }),
        'utf-8',
      );
      const result = checkDemandMap(root);
      assert.equal(result.ok, false);
      assert.ok(
        result.problems.some((p) => p.includes('no-existe-este-servidor')),
        `problemas: ${result.problems.join(' | ')}`,
      );
    } finally {
      /* el tempdir lo limpia el OS */
    }
  });

  it('detecta una capacidad de la politica sin intencion en el mapa', () => {
    const root = tempRoot();
    try {
      // Sin politica en el temp root el invariante no tiene contra que
      // comparar: el mapa vacio pasaria el check sin decir nada.
      writeFileSync(
        join(root, 'config', 'mcp-lifecycle-policy.json'),
        JSON.stringify({
          version: '1.0.0',
          description: 'test',
          servers: {
            'skill-server': { activation: 'always-on' },
            'servidor-fantasma': { activation: 'on-demand' },
          },
        }),
        'utf-8',
      );
      writeFileSync(
        join(root, 'config', 'mcp-demand-map.json'),
        JSON.stringify({ version: '1.0.0', description: 'test', intents: [] }),
        'utf-8',
      );
      const result = checkDemandMap(root);
      assert.equal(result.ok, false);
      assert.ok(
        result.problems.some((p) => p.includes('servidor-fantasma')),
        `problemas: ${result.problems.join(' | ')}`,
      );
    } finally {
      /* el tempdir lo limpia el OS */
    }
  });

  itPrivate('el match es por token completo: rea no matchea dentro de react', () => {
    const map = loadDemandMap();
    const rea = map.intents.find((i) => i.server === 'rea');
    const ctx = map.intents.find((i) => i.server === 'context7');
    assert.ok(rea && ctx);
    const reaScore = scoreIntent(rea, 'leer la documentacion de react').score;
    const ctxScore = scoreIntent(ctx, 'leer la documentacion de react').score;
    assert.equal(reaScore, 0, '`react` no puede matchear con `rea`');
    assert.ok(ctxScore > 0, 'context7 debe matchear documentacion');
  });

  it('normaliza acentos y mayusculas', () => {
    assert.equal(normalize('ANÁLISIS de APK'), 'analisis de apk');
  });

  itPrivate('el modo declarado distingue precargado de a demanda', () => {
    const suggestions = suggest('buscar una skill');
    const skill = suggestions.find((s) => s.server === 'skill-server');
    assert.equal(skill?.mode, 'precargado');
    assert.ok(!skill?.command, 'un server precargado no necesita comando de puente');
    const stack = suggest('aplicaciones nativas').find((s) => s.server === 'stack');
    assert.equal(stack?.mode, 'a-demanda');
    assert.equal(
      stack?.command,
      'node --import tsx src/tools/mcp-call.ts --server stack --tool stack_apps_list',
    );

    const onDemand = suggest('analizar un apk');
    const rea = onDemand.find((s) => s.server === 'rea');
    assert.equal(rea?.mode, 'a-demanda');
    assert.ok(rea?.command?.includes('--server rea'), 'debe dar el comando del puente');
  });

  itPrivate('ordena las intenciones en una muestra fija de 16 consultas del sondeo', () => {
    const cases: Array<[string, string]> = [
      ['memoria-proyecto', 'Qué decidimos en la sesión anterior sobre la Agenda'],
      ['inteligencia-codigo', 'Quién usa esta función al mover una cita'],
      ['navegador-real', 'Probar la pantalla en móvil y escritorio con Playwright'],
      ['diseno', 'Comparar la paleta de colores de las aplicaciones'],
      ['documentacion-framework', 'Consultar la documentación de React'],
      ['leer-web', 'Leer esta página web'],
      ['atlassian', 'Ver la página de Confluence'],
      ['pagos', 'Consultar un cobro por Mercado Pago'],
      ['catalogo-skills', 'Encontrar una guía del catálogo de skills'],
      ['archivos', 'Listar los archivos de la carpeta'],
      ['facts-stack', 'Cuántas aplicaciones nativas tenemos'],
      ['definicion-ts', 'Ir a la definición de una función TypeScript'],
      ['memoria-scratch', 'Grafo temporal de conocimiento para esta sesión'],
      ['pagos', 'Conciliar las ventas de Mercado Pago con el CRM'],
      ['navegador-real', 'Tomar una captura de pantalla en móvil'],
      ['diseno', 'Verificar la tipografía del sitio'],
    ];
    for (const [intent, query] of cases) assert.equal(suggest(query)[0]?.id, intent, query);
  });

  itPrivate('prioriza la lectura para consultas de trabajo en español', () => {
    const cases = [
      ['Qué decidimos en la sesión anterior sobre la Agenda', 'engram', 'mem_search'],
      ['Cuántas aplicaciones nativas tenemos', 'stack', 'stack_apps_list'],
      ['Tomar una captura de pantalla en móvil', 'chrome-devtools', 'take_screenshot'],
      ['Listar los archivos de la carpeta', 'filesystem', 'list_directory'],
    ];
    for (const [query, server, tool] of cases) {
      const best = suggest(query)[0];
      assert.equal(best?.server, server, query);
      assert.equal(best.tools[0], tool, query);
      if (best.mode === 'a-demanda') assert.ok(best.command?.endsWith(' --tool ' + tool));
      else assert.equal(best.command, undefined);
    }
  });

  itPrivate('resuelve consultas de lectura sin activar servicios ni escribir datos', () => {
    const cases = [
      ['Dónde se invoca esta función', 'codegraph_callers'],
      ['Retomar acuerdos del equipo', 'mem_search'],
      ['Sacá una foto de la pantalla', 'take_screenshot'],
      ['Qué hay dentro de la carpeta de descargas', 'list_directory'],
      ['Buscar la referencia oficial de Vue', 'resolve-library-id'],
      ['Documentación de Mercado Pago sobre devoluciones', 'search_documentation'],
      ['Enumerar las carpetas del informe', 'list_directory'],
      ['Mostrame mis carpetas locales', 'list_directory'],
      ['Mostrar los directorios del proyecto', 'list_directory'],
      ['Qué acordamos ayer sobre la compra', 'mem_search'],
      ['Cuántos productos internos tenemos', 'stack_apps_list'],
    ];
    for (const [query, tool] of cases) {
      assert.equal(suggest(query)[0]?.tools[0], tool, query);
    }
  });

  itPrivate('distingue código, archivos y apps afectadas de consultas de negocio', () => {
    const cases = [
      ['Qué módulos llaman a la rutina de resumen', 'codegraph_callers'],
      ['Dónde se usa el método de validación', 'codegraph_callers'],
      ['Qué servicios dependen de esta función', 'codegraph_callers'],
      ['Llamadas a la función de alta', 'codegraph_callers'],
      ['Qué aplicaciones se vieron afectadas tras el merge', 'stack_apps_affected'],
      ['Qué aplicaciones nativas se ven afectadas por la rama', 'stack_apps_affected'],
      ['Qué apps quedarían afectadas al integrar', 'stack_apps_affected'],
      ['Qué se rompe si cambio la firma de esta función', 'codegraph_impact'],
      ['Buscá una guía del stack para probar la integración', 'search_skills'],
      ['¿Hay una guía interna sobre restauración de archivos?', 'search_skills'],
      ['Mostrar qué hay dentro de una carpeta', 'list_directory'],
      ['¿Qué contiene el directorio raíz?', 'list_directory'],
      ['Qué contiene esta carpeta de salida', 'list_directory'],
    ];
    for (const [query, tool] of cases) {
      const best = suggest(query)[0];
      assert.equal(best?.tools[0], tool, query);
      assert.ok(best.matched.includes('lectura:' + tool));
    }
    for (const query of ['Llamadas a clientes', 'Quiénes llaman a soporte', 'El método de pago']) {
      assert.ok(!suggest(query).some((item) => item.tools[0] === 'codegraph_callers'), query);
    }
    assert.ok(
      !suggest('Qué contiene la factura').some((item) => item.tools[0] === 'list_directory'),
    );
    assert.ok(
      !suggest('Cambiar la firma de mi correo').some((item) =>
        item.matched.includes('lectura:codegraph_impact'),
      ),
    );
    assert.equal(suggest('Guía oficial de React')[0]?.server, 'context7');
    assert.equal(suggest('Estado del stack')[0]?.server, 'stack');
  });

  itPrivate('distingue abrir el navegador de leer su guía', () => {
    assert.equal(suggest('Referencia oficial de Playwright para diálogos')[0]?.server, 'context7');
    assert.equal(
      suggest('Captura de pantalla de los ejemplos de Playwright')[0]?.server,
      'chrome-devtools',
    );
    assert.equal(suggest('Guía oficial de Mercado Pago')[0]?.server, 'mercadopago');
  });

  itPrivate('conserva el navegador con extensión y los demás usos del navegador aislado', () => {
    assert.equal(
      suggest('Captura de pantalla en Chrome real del owner con extensión')[0]?.server,
      'browse',
    );
    assert.equal(suggest('Click con Playwright')[0]?.tools[0], 'click');
    assert.equal(suggest('Captura de pantalla en móvil')[0]?.mode, 'a-demanda');
    assert.equal(
      suggest('Grafo temporal de conocimiento para esta sesión')[0]?.id,
      'memoria-scratch',
    );
  });

  itPrivate('responde con el servidor correcto para una tarea tipica', () => {
    const cases: Array<[string, string]> = [
      ['analizar un apk', 'rea'],
      ['leer la documentacion de react', 'context7'],
      ['tokens del design system', 'gv-design-system'],
      ['jira de la entrega', 'gv-analytics-atlassian'],
      ['definicion de la funcion', 'lsp-server'],
    ];
    for (const [query, expected] of cases) {
      const best = suggest(query)[0];
      assert.equal(best?.server, expected, `"${query}" deberia resolver a ${expected}`);
    }
  });
});
