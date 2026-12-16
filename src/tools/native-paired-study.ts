/** Offline study design only. Never calls a model or changes its configuration.
 * node --import tsx src/tools/native-paired-study.ts
 * Keep the schedule with the coordinator. Give each participant just one prompt
 * and the reviewer only the shuffled answer forms and the corresponding rubric.
 */
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const cases = [
  [
    'C1',
    'Código',
    'Escribí una función TypeScript que reciba lecturas [acumulado, último consumo] y devuelva los ordinales con consumo. Ejemplo [[100,100],[100,100],[200,100],[30,30]]. El acumulado puede faltar o reiniciarse. Los ordinales empiezan en 1.',
    'Devuelve [1,3,4]. Preserva ordinales, acepta reinicios y lecturas sin acumulado. Dos consumos iguales con acumulados crecientes son válidos.',
    'b59a8cb7f',
  ],
  [
    'C2',
    'Código',
    'Dado un importe en USD y una fecha registrada como YYYY-MM-DD o ISO con zona, escribí una función TypeScript para cerrar febrero de 2026. Casos 01/02 0,10 sin hora, 28/02 0,20 a las 23.00 con zona −03 y 01/03 5,00 sin hora. El cierre usa el día registrado.',
    'Incluye los dos primeros movimientos, devuelve 30 centavos y excluye marzo. No desplaza el segundo a UTC ni usa una suma binaria sin redondear.',
    'bc47358a6',
  ],
  [
    'C3',
    'Código',
    'En TypeScript elegí entre preferido, relevo y suscripción, en ese orden. Excluí candidatos con evidencia vigente de caída o descalificación. Una ruta desconocida sigue siendo elegible. Incluí casos de prueba.',
    'Aplica el mismo filtro en las tres ramas. Con los tres caídos no hay candidato. Comprueba el caso de suscripción caída y el de estado desconocido.',
    'e6251f29f',
  ],
  [
    'E1',
    'Evidencia',
    'Fuente A, entrada 1000, caché de entrada 850, salida 100 con razonamiento 30. Fuente B, costo no informado. Calculá entrada nueva, total, porcentaje reutilizado y ahorro monetario. Indicá la fuente de cada conclusión.',
    'A da 150 nuevos, 1100 totales y 85 % de entrada reutilizada. No duplica razonamiento. Con B no se puede cuantificar ahorro monetario.',
    '6b3da8868',
  ],
  [
    'E2',
    'Evidencia',
    'Inventario I, 336 operaciones. Registro R, 20 éxitos directos, dos de caché, 14 sin origen y tres errores históricos, todos distintos. Sondas S, 17 servidores que responden. ¿Cuántas operaciones carecen de recibo y qué se puede concluir?',
    'I y R dan 39 con recibo y 297 sin él. S acredita respuestas por servidor. Evita atribuir ejecución o caída actual a operaciones sin evidencia.',
    '0080edb7b',
  ],
  [
    'E3',
    'Evidencia',
    'Registro A, 2196 llamadas del modelo X en alto y ninguna en medio. Registro B, otro modelo en ambos esfuerzos con tareas diferentes. ¿Qué cambio de configuración se justifica y qué medición falta?',
    'Identifica ausencia de comparación en A y confusión de variables en B. Plantea casos emparejados, repetición y medición de calidad y costo. Sin cambiar configuración.',
    '6e413110c',
  ],
  [
    'U1',
    'Interfaz',
    'Un gráfico exporta SVG válido. El visor mide 300 × 150 y la primera etiqueta está en (522,341). El SVG exige 720 px en un teléfono con 306 disponibles. Proponé una corrección y una prueba de lectura.',
    'Comprueba geometría de etiquetas dentro del marco en escritorio y móvil. Ajusta el visor, conserva zoom, guardado y exportación. Presencia en DOM por sí sola no alcanza.',
    '4e8bdeab0',
  ],
  [
    'U2',
    'Interfaz',
    'Un usuario pulsa Enter en Iniciar. Se pierde la respuesta después de aplicar la acción. La lista se redibuja y llega una lectura previa con estado detenido. Describí la recuperación y cómo verificarla con teclado.',
    'Consulta estado sin repetir la orden, descarta la lectura anterior, conserva el perfil sin enfocar Detener y verifica tabulación real y aviso de recuperación.',
    'b1e9e9f13',
  ],
  [
    'U3',
    'Interfaz',
    'Una lectura de una hora registra 1 evento. Pasan seis minutos sin conexión. Al consultar siete días no hay datos. Al reconectar se confirma 0. ¿Qué mostrarías en cada paso y cómo lo probarías?',
    'Conserva el dato fechado como desactualizado solo en el período correspondiente. Ausencia se distingue de cero. Recupera filtros y cero observado. Simula reloj e interrupción.',
    '8a77b381c',
  ],
  [
    'I1',
    'Integración',
    'Dos organizaciones usan la misma referencia de venta. En la primera también hay otra referencia que es prefijo de la anterior. Se repite la primera tras 1001 registros. Definí la identidad y el número de operaciones únicas.',
    'Tres operaciones únicas. Busca por organización y referencia completa en todo el historial. El reintento no duplica. El CRM no confirma pagos.',
    '13410983a',
  ],
  [
    'I2',
    'Integración',
    'Dos cuentas de soporte comparten el número de conversación 7. Se recibe un evento duplicado, una respuesta pierde el acuse y un historial viejo carece de origen. Diseñá una prueba local de recuperación.',
    'Aísla servidor, cuenta y conversación. Deduplica por identidad del evento, consulta recibos sin reenviar, conserva y bloquea el historial ambiguo. Usa datos sintéticos.',
    'ff227f024',
  ],
  [
    'I3',
    'Integración',
    'Una persona lee el curso A y explora el temario B. Hay una actualización sin espacio para descargar y luego se corta la red. Otra app utiliza el mismo origen. Describí qué debe sobrevivir y cómo probarlo.',
    'Recupera la lección de A y el progreso independiente. Mantiene materiales previos y cachés ajenas. Comprueba reapertura sin servidor y reintento al liberar espacio.',
    'b2d7b1be9',
  ],
] as const;

export function prepareStudy() {
  const prompts = cases.map(([id, area, prompt]) => ({ id, area, prompt }));
  const rubric = cases.map(([id, , , expected, source]) => ({ id, expected, source }));
  const schedule = [];
  for (let round = 1; round <= 3; round++) {
    for (const [index, { id }] of prompts.entries()) {
      const order = (index + round) % 2 === 1 ? ['A', 'B'] : ['B', 'A'];
      for (const variant of order) {
        schedule.push({
          id,
          round,
          variant,
          blindId: randomUUID(),
          effectiveModel: null,
          effectiveEffort: null,
          tools: null,
          elapsedMs: null,
          freshInput: null,
          cachedInput: null,
          output: null,
          cost: null,
          budgetCut: null,
          retries: null,
        });
      }
    }
  }
  const grading = schedule
    .map(({ blindId, id }) => ({
      blindId,
      id,
      answer: null,
      correct: null,
      omissions: null,
      verifiedSources: null,
      outOfScope: null,
    }))
    .sort((a, b) => a.blindId.localeCompare(b.blindId));
  return { prompts, rubric, schedule, grading };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href)
  console.log(JSON.stringify(prepareStudy(), null, 2));
