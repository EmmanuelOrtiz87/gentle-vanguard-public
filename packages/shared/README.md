# `@gentle-vanguard/shared`

Primitivas compartidas del núcleo de GentleVanguard. Centraliza utilidades que antes aparecían
duplicadas en varios scripts y elimina discrepancias entre implementaciones de BM25, lectura de
argumentos y manejo de archivos JSON.

Este paquete forma parte del código exportado a la distribución pública del stack.

## Módulos exportados

| Módulo                   | Exportaciones principales                                           | Uso                                                                          |
| ------------------------ | ------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `src/bm25.ts`            | `tokenize`, `bm25Score`, `BM25_DEFAULTS`, `Bm25Options`             | Ranking léxico determinista para búsqueda de skills, guías y conocimiento.   |
| `src/parse-args.ts`      | `parseArgs`, `hasFlag`, `flagValue`, `ParsedArgs`                   | Parseo uniforme de flags CLI sin dependencias externas.                      |
| `src/fs-json.ts`         | `ensureDir`, `readJson`, `writeJson`, `fileExists`                  | Lectura y escritura segura de JSON en disco con creación previa de carpetas. |
| `src/result.ts`          | `ok`, `err`, `isOk`, `isErr`, `Result`                              | Tipo discriminado para propagar resultados y errores sin excepciones mudas.  |
| `src/process-metrics.ts` | `readProcessMetrics`, `readProcessMetricsHistory`, `ProcessMetrics` | Lectura tipada de métricas operativas de procesos y su historial.            |

`src/short-request.ts` contiene el contrato de solicitud corta compartido por consumidores internos
del workspace.

## Consumo en el workspace

```ts
import { bm25Score, parseArgs, ok, err, readJson } from '@gentle-vanguard/shared';
```

## Verificación

```sh
pnpm --filter @gentle-vanguard/shared test
```

Las pruebas corren con `node:test` mediante `tsx` sobre `packages/shared/tests/*.test.ts`.
