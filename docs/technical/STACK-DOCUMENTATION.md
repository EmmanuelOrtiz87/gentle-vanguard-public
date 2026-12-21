# GentleVanguard · Documentación técnica

Este manual amplía el [README principal](../../README.md) y acompaña al mapa de arquitectura
([`ARCHITECTURE.md`](../../ARCHITECTURE.md)) y al inventario generado
([`docs/generated/STACK-FACTS.md`](../generated/STACK-FACTS.md)). Versión vigente: `4.10.0`.

## 1. Modelo mental

GentleVanguard cubre cuatro responsabilidades concretas sobre un entorno local-first:

1. **Orquestar:** clasificar el pedido, seleccionar el perfil o modelo apropiado y derivar el
   trabajo cuando aporta valor real.
2. **Conservar:** persistir decisiones arquitectónicas, trazas, eventos operativos y checkpoints en
   almacenamiento local.
3. **Verificar:** ejecutar puertas deterministas de tipos, lint, pruebas, seguridad, documentación y
   salud del entorno.
4. **Aprender:** registrar consumo, resultados de routing y fricciones sin mutar código crítico por
   cuenta propia.

```mermaid
flowchart LR
  R[Solicitud] --> I[Preprocesamiento]
  I --> O[Orquestación]
  O --> C{Riesgo y alcance}
  C -->|Chico o estándar| F[ODD inline-first]
  C -->|Multi-sesión o alto riesgo| S[Feature-doc o SDD]
  F --> G[Quality Gates y pruebas]
  S --> G
  G --> X[Recibo, traza y evidencia]
  X --> L[Métricas y memoria Engram]
```

## 2. Capas del sistema

```mermaid
flowchart TB
  L1[Herramientas IA: OpenCode, Codex, Antigravity, Copilot, ZCode, MiniMax, Kimi, Qoder] --> L2[Orquestación, ODD y SDD opt-in]
  L2 --> L3[22 Agentes y 263 Skills canónicas]
  L3 --> L4[Engram, Nexus SQLite, CodeGraph y Graphify]
  L4 --> L5[Watchtower, Dashboard, Command Center y 27 Apps registradas]
```

### Orquestación y sesión

- `src/session/session-autostart.ts` y `src/session/session-autostart-detached.ts`: inicializan la
  sesión (143 pasos definidos en `config/session-autostart.config.json`, 132 habilitados, con fase 1
  rápida y pasos lazy en segundo plano).
- `src/orchestration/route-and-delegate.ts` y `src/orchestration/recommend-agent.ts`: clasifican
  intenciones, resuelven rutas editoriales y delegan según contratos.
- `config/auto-delegation.json`: reglas de derivación por dominio.
- `config/model-router.json` y `config/model-health-registry.json`: perfiles, capacidades, costo,
  contexto y cadenas de fallback con evidencia local.

### Modos de ejecución (ODD y SDD opt-in)

El flujo por defecto es directo (`inline-first`): explorar, implementar y verificar en el alcance
tocado. El flujo formal por especificación (SDD) queda disponible como vía opt-in para cambios
estructurales o multi-sesión:

| Fase | Agente | Entregable |
| --- | --- | --- |
| Explore | `sdd-explore` | Alcance, preguntas abiertas y requisitos |
| Design | `sdd-design` | Arquitectura, contratos, riesgos y límites |
| Apply | `sdd-apply` | Implementación acotada por slices |
| Verify | `sdd-verify` | Pruebas, typecheck, lint y veredicto con evidencia |

## 3. Agentes, skills y servidores MCP

- **Agentes (22):** definidos en `.opencode/agents/` y referenciados en `opencode.json`. OpenCode
  opera en scope de sesión (`npm run opencode:session`, `NORM-OPENCODE-001`) para impedir que una
  sesión interactiva sobrescriba el canon.
- **Skills (263 canónicas, 265 indexadas, 29 críticas):** viven en `skills/` con frontmatter y
  triggers verificados por `npm run gates:skills`. Las 29 críticas se sincronizan a las superficies
  externas con `src/integrations/zcode-sync.ts`.
- **MCP (16 servidores en `config/mcp-registry.json`):** política de carga en
  `config/mcp-lifecycle-policy.json`. Solo tres quedan precargados (`engram`, `skill-server` y
  `codegraph`); el resto se invoca bajo demanda por `npm run mcp:call` sin inflar el contexto. La
  operabilidad real de cada capacidad se mide con `npm run mcp:probe`.

## 4. Memoria, grafos y estado

| Componente | Ubicación | Responsabilidad |
| --- | --- | --- |
| Engram | MCP local y binario `engram` | Memoria persistente entre sesiones y herramientas |
| Nexus | `.runtime/gentle-vanguard.db` | SQLite WAL (45 tablas, 24 migraciones) para métricas, eventos y trazas |
| CodeGraph | `.codegraph/` (MCP) | Navegación interactiva de símbolos, callers y callees |
| Graphify | `graphify-out/` | Grafo AST determinista para consultas repo-level y `graphify diff` |
| Checkpoints y snapshots | `.session/checkpoints/`, `.session/snapshots/` | Recuperación previa a cambios destructivos o riesgosos |
| Audit y event store | `.session/audit/`, `.session/event-store/` | Registro auditable de operaciones y eventos |

Las bases locales, tokens, logs, `.runtime/` y `.session/` permanecen fuera de Git y fuera de toda
distribución pública.

## 5. Observabilidad y Dashboard

La superficie principal de observabilidad vive en `apps/web-dashboard/` (React, TypeScript y Vite):

- `server/websocket-server.ts`: API HTTP y WebSocket en `127.0.0.1` (puerto dinámico persistido en
  `.runtime/dashboard-ports.json`, por defecto `8080`).
- `server/real-data.ts` y `server/database/manager.ts`: lectura directa de Nexus y estado de sesión
  sin datos simulados.
- `src/ops/dashboard-start.ts` y `src/ops/dashboard-stop.ts`: ciclo de vida con watchdog y parada
  ordenada.

```bash
npm run dashboard:start
npm run dashboard:stop
```

## 6. Ecosistema de aplicaciones

El registro único (`config/apps.registry.json`) declara 27 aplicaciones (21 nativas bajo Command
Center y 6 de clientes bajo GV Sandbox), complementadas por `apps/command-center` (`:8090`) y
`apps/corporate-web` (ciclo de vida web en `:4188`):

| Grupo | Aplicaciones principales | Operación |
| --- | --- | --- |
| Operación y control | Command Center, Web Dashboard, GV Analytics, GV Sandbox | Bajo demanda, loopback-only |
| Contenido, web y diseño | Content Studio (`content-cms`), Academy (`academy-web`), Web + Academy (`academy-landing` / `corporate-web`), CRM Studio, Portal de Cliente, Design Hub, Design Gallery, Prompt Studio, Archify Studio | Bajo demanda; sitios públicos exportados por `web:publish` |
| Conocimiento y auditoría | GV Knowledge Ops, GV Service Desk, GV Censor, GV English Lab | SQLite local por app; sin dependencias cruzadas en runtime |
| Productos con repo independiente | GV Music, GV Agenda, GV Deck, GV Voice Studio, GV Connect | Fuente en `apps/`; exportación controlada a 5 repos hermanos privados |
| Sandbox de clientes | Phone Auth Sandbox, Genesis 3D Catalog, Agenda Kairós, Malabis Indumentaria, WhatsApp Viandas Bot, WhatsApp Lead-Capture Bot | Aisladas en `GV Sandbox` (`:4000`) |

El listado completo de puertos y comandos está en [`docs/OPERATIONS.md`](../OPERATIONS.md) y las
referencias generadas por app en [`docs/operations/REFERENCIAS-DE-APPS.md`](../operations/REFERENCIAS-DE-APPS.md).

## 7. Seguridad y resiliencia autónoma

- **Prevención de fugas:** `secretlint`, `scan:secrets:gate`, Gitleaks, SBOM CycloneDX y provenance
  SLSA en entregas. Las credenciales viven solo en variables de entorno o archivos ignorados.
- **Guardrail Orchestrator (`src/security/guardrail-orchestrator.ts`):** clasifica incidentes en 10
  categorías (configuración, red, modelo, base de datos, git, seguridad, recursos, razonamiento,
  calidad y desconocido), decide la acción correctiva y registra aprendizaje en
  `.session/guardrails/incidents.jsonl`.
- **Loop guard (`src/core/orchestrator-loop-guard.ts`):** detecta estrategias repetidas sin avance
  y fuerza cambio de enfoque o escalación.
- **Watchtower (`src/core/maintenance-watchtower.ts`):** ejecuta 38 checks registrados sobre 36
  componentes del stack (`npm run watchtower:health`).
- **Política de errores (`NORM-ERROR-POLICY-001`):** ratchet contra `catch` silenciosos
  (`npm run errors:check`) y lecturas JSON estrictas mediante `src/core/json-io.ts`.

## 8. Operación diaria y verificación

```bash
npm run typecheck
npm run lint
npm test
npm run watchtower:health
npm run db:health
npm run docs:facts:check
npm run docs:validate-links
npm run graphify -- diff
```

## 9. Publicación y distribución

La estrategia de superficies (privado, distribución pública `gentle-vanguard-public`, marca web
`gentlevanguard.github.io` y los 5 repositorios privados de apps independientes) está documentada en
[`docs/REPOSITORY-PUBLICATION.md`](../REPOSITORY-PUBLICATION.md). La sincronización al repositorio
público usa `src/infrastructure/sync-to-public.ts` con allowlist estricta y verificación post-push
por readback (`src/infrastructure/public-readback.ts`).

## 10. Diagnóstico rápido

| Síntoma | Comprobación |
| --- | --- |
| Dashboard no responde | `npm run watchtower:health` y revisar `.runtime/dashboard-ports.json` |
| Un servidor MCP falla | `npm run mcp:probe` y `npm run mcp:doctor` |
| Cifras desactualizadas en docs | `npm run stack:facts` y `npm run docs:facts:check` |
| Procesos huérfanos o puerto ocupado | `npm run process:hygiene` y `npm run port:trace -- <puerto>` |
| Worktree paralelo pendiente | `npm run worktrees:check` |
