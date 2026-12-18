import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Script } from 'node:vm';

// Copia revisada del recurso manual de UpBuilding. Solo código fijo y datos ficticios.
// No se consulta Khorall ni se ejecuta código obtenido de una entrada externa.
const script =
  new Script(String.raw`// Diagnóstico manual de expedientes sintéticos. Sin efectos externos.
const texto = x => typeof x === 'string' && x.trim().length > 0;
const revision = x => Number.isSafeInteger(x) && x > 0;
const fecha = x => texto(x) && /^\d{4}-\d{2}-\d{2}$/.test(x) && Number.isFinite(Date.parse(x)) && new Date(x).toISOString().slice(0,10) === x;
function revisar(x) {
  if (!x || x.tipo !== 'FICTICIO' || !texto(x.id) || !/^AX42-[1-9]\d*$/.test(x.id) || !fecha(x.fecha)) return 'IDENTIFICACION_INVALIDA';
  if (x.intentos !== 0) return 'REVISAR_HISTORIAL';
  if (!texto(x.audiencia) || !texto(x.pedido) || !texto(x.limites)) return 'PEDIDO_INCOMPLETO';
  if (!Array.isArray(x.fuentes) || !x.fuentes.length || !x.fuentes.every(texto)) return 'FALTAN_FUENTES';
  if (x.operacion === 'CREAR') return 'REVISAR_BORRADOR';
  if (x.operacion !== 'ACTUALIZAR') return 'OPERACION_INVALIDA';
  const f = x.ficha;
  if (!f || !texto(f.titulo) || !texto(f.seccion) || !revision(f.base) || !revision(f.vigente)) return 'FICHA_INCOMPLETA';
  if (f.base !== f.vigente) return 'REVISION_DISTINTA';
  if (!texto(f.original) || !texto(f.propuesta)) return 'COMPARACION_INCOMPLETA';
  return f.original === f.propuesta ? 'SIN_CAMBIOS' : 'REVISAR_DIFERENCIAS';
}
let resultado;
try { resultado = revisar(JSON.parse(process.env.SKILL_INPUT || process.argv[2] || '{}')); }
catch { resultado = 'ENTRADA_INVALIDA'; }
console.log(resultado);`);

const ficha = {
  titulo: 'Ayuda de Portal Ejemplo',
  seccion: 'Comprobantes',
  base: 8,
  vigente: 8,
  original: 'Descarga en PDF.',
  propuesta: 'Descarga en PDF.',
};
const base = {
  id: 'AX42-13',
  tipo: 'FICTICIO',
  fecha: '2026-12-16',
  intentos: 0,
  audiencia: 'Atención',
  pedido: 'Comparar',
  limites: 'Solo borrador',
  fuentes: ['Informe 48 r4 Descargas', 'DEMO-13'],
  operacion: 'ACTUALIZAR',
  ficha,
};

const casos = [
  [{}, 'SIN_CAMBIOS'],
  [{ id: 'AX42-14', ficha: { ...ficha, vigente: 9 } }, 'REVISION_DISTINTA'],
  [{ id: 'AX42-12', ficha: undefined }, 'FICHA_INCOMPLETA'],
  [{ id: 'AX42-11', operacion: 'CREAR', ficha: undefined }, 'REVISAR_BORRADOR'],
  [{ intentos: 1 }, 'REVISAR_HISTORIAL'],
  [{ tipo: '' }, 'IDENTIFICACION_INVALIDA'],
  [{ ficha: { ...ficha, propuesta: 'Descarga en formato PDF.' } }, 'REVISAR_DIFERENCIAS'],
  [{ ficha: { ...ficha, propuesta: '  ' } }, 'COMPARACION_INCOMPLETA'],
  [{ audiencia: '' }, 'PEDIDO_INCOMPLETO'],
  [{ fuentes: [] }, 'FALTAN_FUENTES'],
  [{ operacion: 'PUBLICAR' }, 'OPERACION_INVALIDA'],
] as const;

function salida(variable?: string, argumento?: string) {
  const lineas: unknown[] = [];
  script.runInNewContext(
    {
      process: {
        env: { SKILL_INPUT: variable },
        argv: ['node', 'validar_expediente.js', argumento],
      },
      console: { log: (valor: unknown) => lineas.push(valor) },
    },
    { timeout: 1000 },
  );
  return lineas;
}

function comprobarAmbasEntradas(entrada: string, esperado: string) {
  assert.deepEqual(salida(entrada), [esperado]);
  assert.deepEqual(salida(undefined, entrada), [esperado]);
}

for (const [cambio, esperado] of casos) {
  test('Expediente ficticio · ' + esperado, () => {
    const entrada = JSON.stringify({ ...base, ...cambio });
    comprobarAmbasEntradas(entrada, esperado);
  });
}
test('Entrada JSON incompleta', () => {
  comprobarAmbasEntradas('{', 'ENTRADA_INVALIDA');
});
test('La entrada inválida no se reemplaza por otro expediente', () => {
  assert.deepEqual(salida('{', JSON.stringify(base)), ['ENTRADA_INVALIDA']);
  assert.deepEqual(salida(), ['IDENTIFICACION_INVALIDA']);
});
test('Una revisión posterior prevalece aunque la propuesta sea incompleta', () => {
  comprobarAmbasEntradas(
    JSON.stringify({ ...base, ficha: { ...ficha, vigente: 9, propuesta: '' } }),
    'REVISION_DISTINTA',
  );
});
test('Una fecha inexistente no identifica un expediente', () => {
  comprobarAmbasEntradas(
    JSON.stringify({ ...base, fecha: '2026-02-29' }),
    'IDENTIFICACION_INVALIDA',
  );
});
