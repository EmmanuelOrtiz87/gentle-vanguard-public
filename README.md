# GentleVanguard

![GentleVanguard · Capa local-first de orquestación, memoria y verificación para equipos con IA](docs/assets/covers/gentle-vanguard-public-cover.png)

<p align="center">
  <img src="https://img.shields.io/badge/Versi%C3%B3n-4.10.0-06B6D4?style=flat-square&labelColor=0B1020" alt="Versión">
  <img src="https://img.shields.io/badge/Licencia-MIT-06B6D4?style=flat-square&labelColor=0B1020" alt="Licencia">
  <img src="https://img.shields.io/badge/Plataforma-Windows%20%7C%20macOS%20%7C%20Linux-06B6D4?style=flat-square&labelColor=0B1020" alt="Plataforma">
</p>

<p align="center"><strong>Capa local-first de orquestación, memoria y verificación para equipos que desarrollan con asistentes de IA.</strong></p>

<p align="center">
  <strong>Versión 4.10.0</strong> (Licencia MIT) · <a href="https://gentlevanguard.github.io/">Sitio institucional</a> · <a href="https://gentlevanguard.github.io/academy/">Academia técnica</a> · <a href="demos/README.md">Guías prácticas</a>
</p>

---

## Cuándo usar GentleVanguard

Si retomás un proyecto después de varios días, podés recuperar las decisiones del equipo y comprobar
qué pruebas corresponden al cambio. GentleVanguard reúne esas tareas en un entorno local para
trabajar con asistentes de programación. Empezá por la [instalación](#inicio-rápido) y seguí una
[demostración](demos/README.md) con un proyecto de prueba.

## El problema que resuelve

El desarrollo con asistentes de código presenta fricciones comunes al escalar en proyectos reales:

- **Pérdida de contexto:** cada sesión comienza desde cero; decisiones técnicas, restricciones y
  acuerdos previos se pierden al reiniciar el entorno o alternar entre herramientas.
- **Calidad dispar:** la misma instrucción produce resultados dispares según el modelo y el momento,
  sin validación continua de las reglas del proyecto.
- **Deriva arquitectónica:** se introducen cambios sin revisión que acumulan deuda técnica invisible
  en la base de código.
- **Costos y consumo opacos:** el gasto de tokens, reintentos y tiempo de ejecución queda disperso
  en el historial del chat.

Herramientas como Cursor, Claude Code, Codex y Copilot escriben código. **GentleVanguard aporta la
estructura que les falta:** orquestación de tareas, memoria persistente, puertas de calidad
independientes y observabilidad en tiempo real, operando de forma 100% local en tu máquina.

---

## Qué aporta al flujo de trabajo

| Capacidad                         | Beneficio concreto                                                                                                                                                                                                                                                               |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Orquestación de tareas**        | Cada requerimiento se asigna a un agente especialista (análisis, arquitectura, desarrollo, calidad, operaciones o gobernanza). El trabajo directo en línea (inline-first) es la vía habitual; las especificaciones formales (SDD) se activan a demanda en cambios estructurales. |
| **Memoria técnica persistente**   | Decisiones, contexto del proyecto e historial técnico persisten entre sesiones y herramientas. Una sesión nueva retoma con precisión donde cerró la anterior.                                                                                                                    |
| **Gobernanza y verificación**     | Puertas de calidad independientes, auditoría de dependencias y contratos explícitos entre fases. El monitor de salud registra 38 checks; el conjunto que se ejecuta depende del entorno. La calidad se verifica con evidencia, no se presupone.                                  |
| **Observabilidad en tiempo real** | Sesiones, consumo de tokens, tiempos de respuesta, costos estimados y tasas de éxito se registran en una base local como datos medibles.                                                                                                                                         |

---

## Inventario y novedades de la versión 4.10.0

Inventario de referencia del lanzamiento del 18 de diciembre de 2026. El número de comandos
corresponde al archivo `package.json` del tag `v4.10.0` del proyecto de origen.

| Elemento              | Valor vigente                     |
| --------------------- | --------------------------------- |
| Versión del paquete   | 4.10.0                            |
| Agentes OpenCode      | 22                                |
| Habilidades canónicas | 263 (265 indexadas · 29 críticas) |
| Nexus (SQLite local)  | 45 tablas · 24 migraciones        |
| Comandos npm          | 763                               |

- **Selección de modelos.** El enrutador considera las capacidades, el costo y el contexto
  disponible. Si dos opciones empatan, usa evidencia local de consumo para ajustar la elección.
- **Continuidad.** Los recordatorios tienen en cuenta la actividad de cada conversación y sugieren
  cuándo preparar un resumen para continuar en otra sesión.
- **Verificación.** Las sondas automáticas se limitan a modelos locales. Los informes diferencian la
  configuración declarada de las observaciones de uso.

---

## Demostraciones prácticas

El directorio [`demos/`](demos/README.md) contiene 8 recorridos paso a paso orientados a diferentes
roles, con comandos reales y salidas esperadas:

| Demostración                                                                          | Audiencia        | Enfoque principal                                               |
| ------------------------------------------------------------------------------------- | ---------------- | --------------------------------------------------------------- |
| [01 — Incorporación al equipo](demos/01-dev-developer-onboarding/DEMO.md)             | Desarrolladores  | Primera sesión, hooks de Git y comandos básicos de CLI          |
| [03 — Memoria y continuidad](demos/03-dev-engram-memory-and-continuity/DEMO.md)       | Desarrolladores  | Memoria persistente y traspaso de contexto entre sesiones       |
| [04 — Puertas de calidad y auditoría](demos/04-dev-quality-gate-review-audit/DEMO.md) | Líderes técnicos | Puertas de control, auditorías y revisión técnica independiente |
| [06 — Visión ejecutiva](demos/06-exec-executive-overview/DEMO.md)                     | Dirección        | Impacto operativo, indicadores de rendimiento y tableros        |

Para acceder al catálogo completo, consulte [`demos/README.md`](demos/README.md).

---

## Cómo funciona

![Arquitectura local-first de GentleVanguard v4.10.0](docs/assets/diagrams/gv-public-architecture.png)

El ciclo de ejecución es directo y estructurado: entender, diseñar, construir y comprobar.

```mermaid
flowchart LR
  U[Solicitud inicial] --> O[Orquestador]
  O --> B[Análisis: requisitos]
  B --> S[Arquitectura: diseño]
  S --> D[Desarrollo: construcción]
  D --> Q[Calidad: comprobación]
  Q --> R[Resultado verificable]
```

A nivel interno, una arquitectura modular conecta los componentes clave del sistema:

```mermaid
flowchart TB
  A[Operador o IDE] --> O[Orquestación central]
  O --> G[Agentes especializados]
  G --> K[Habilidades bajo demanda]
  G --> M[Memoria persistente: Engram]
  O --> H[Monitoreo de salud: Watchtower]
  H --> W[Tableros y registros: Nexus]
```

La documentación técnica ampliada, esquemas y contratos están disponibles en
[`docs/technical/STACK-DOCUMENTATION.md`](docs/technical/STACK-DOCUMENTATION.md).

---

## Inicio rápido

Requisitos: Node.js 22.18+ (24 LTS recomendado), pnpm 11+ y Git. Compatible con Windows, macOS y
Linux.

### Instalador para Windows

Descargá **Gentle-Vanguard-Setup-4.10.0.exe** y su archivo de comprobación `.sha256` desde la
[versión oficial v4.10.0](https://github.com/EmmanuelOrtiz87/gentle-vanguard-public/releases/tag/v4.10.0).

El instalador prepara el entorno de trabajo. Esta versión no tiene firma Authenticode, por lo que
Windows puede indicar que desconoce al editor. Descargá también el archivo `.sha256` de la misma
versión. Desde la carpeta de descargas, ejecutá estos comandos en PowerShell.

```powershell
Get-FileHash .\Gentle-Vanguard-Setup-4.10.0.exe -Algorithm SHA256
Get-Content .\Gentle-Vanguard-Setup-4.10.0.exe.sha256
```

Compará el hash calculado con los 64 caracteres del archivo de referencia. Si difieren, detené la
instalación. Si coinciden, verificaste la integridad de la descarga. La identidad del editor
requiere una firma digital válida. Si descargás el binario directamente desde la raíz de este
repositorio en lugar de la sección Releases, el mismo archivo figura como `Gentle-Vanguard.exe`
junto a `Gentle-Vanguard.exe.sha256`.

### Instalación desde el código fuente

```sh
git clone https://github.com/EmmanuelOrtiz87/gentle-vanguard-public.git
cd gentle-vanguard-public
corepack enable          # Habilita pnpm de forma nativa sin instalaciones globales
npm run setup            # Inicializa prerrequisitos, dependencias, base Nexus y validadores
```

### Inicialización guiada con plan firmado

Permite auditar exactamente qué cambios realizará el sistema antes de escribir en disco. El
asistente realiza un relevamiento en modo sólo lectura, presenta los componentes seleccionados y
firma el plan con un identificador SHA-256:

```sh
npx tsx src/quickstart/quickstart.ts                          # Relevamiento y emisión del plan firmado
npx tsx src/quickstart/quickstart.ts --accept-plan <id-plan>  # Aplica únicamente los cambios aprobados
```

### Puesta en marcha de la sesión

```sh
npm run session:autostart:detached   # Inicia la sesión de trabajo y los procesos de fondo
npm run watchtower:health -- --full  # Ejecuta los checks de salud del entorno
```

---

## Compatibilidad con herramientas de IA

La configuración del stack está formalmente auditada para:

- **OpenCode**
- **Codex**
- **ZCode**
- **MiniMax Code**
- **GitHub Copilot**
- **Antigravity**

El proceso de auditoría valida perfiles de ejecución, instrucciones de sistema, habilidades cargadas
y servidores MCP configurados. Para conocer el detalle por plataforma, consulte la
[matriz de compatibilidad](docs/guides/COMPATIBILITY-MATRIX.md).

---

## Glosario de conceptos

| Concepto                                | Definición técnica                                                                                                                                                  |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Engram**                              | Sistema de memoria persistente para ingeniería: observaciones, decisiones y contexto operativo almacenados localmente que sobreviven entre sesiones y herramientas. |
| **Nexus**                               | Base de datos operacional local (SQLite) para métricas de consumo, trazas de ejecución, eventos y alertas del sistema.                                              |
| **Watchtower**                          | Monitor de salud continuo: 38 checks automatizados registrados que verifican la integridad funcional del stack. El subconjunto ejecutado depende del entorno.       |
| **Autostart de sesión**                 | Comando único que inicializa el entorno operativo: asignación de ID de sesión, memoria, verificadores y servicios en segundo plano.                                 |
| **Puertas de revisión (RDD)**           | Evaluación independiente que audita la evidencia técnica y el nivel de riesgo antes de dar por completado un cambio.                                                |
| **SDD (Desarrollo por especificación)** | Flujo formal optativo (requisitos → diseño → construcción → verificación) para cambios de alto impacto; las tareas habituales operan en modo directo.               |
| **Graphify**                            | Constructor de grafos de conocimiento sobre la base de código y la documentación técnica, utilizado para navegación y análisis de impacto.                          |

---

## Alcance de la distribución pública

Este repositorio contiene el núcleo en TypeScript, las primitivas compartidas de ejecución, los
asistentes de instalación y la documentación técnica curada. Las aplicaciones operativas internas,
proyectos de clientes, contenidos propietarios y registros confidenciales de sesión permanecen
excluidos de la distribución pública. El sitio web institucional y la Academia cuentan con un
despliegue web independiente.

---

## Documentación de referencia

- [Guía de inicio](docs/getting-started/README.md)
- [Arquitectura del sistema](docs/architecture/README.md)
- [Catálogo de demostraciones](demos/README.md)
- [Historial de versiones](CHANGELOG.md)
- [Proceso de publicación](docs/guides/RELEASE-PROCESS.md)

---

## Licencia

Distribuido bajo licencia MIT © 2026 Emmanuel Ortiz. Consultá el archivo [LICENSE](LICENSE) para más
información.
