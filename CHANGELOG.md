# Changelog

## [4.12.0] - 2026-12-30

- **Selección de modelos.** El respaldo exige una señal de disponibilidad vigente. Un aviso de cuota
  repetido ya no provoca dos cambios consecutivos en el mismo observador.
- **Recuperación local.** Los controles de continuidad distinguen una copia terminada de una
  rotación pendiente y permiten medir el intervalo entre dos respaldos.
- **Instalador de Windows.** El empaquetado limita los archivos de configuración y comprueba los
  insumos de la distribución para reducir el riesgo de incluir material privado.

## [4.11.5] - 2026-12-23

- **Asistente en español.** La bienvenida, las instrucciones y los mensajes de error usan el mismo
  idioma que el aviso de privacidad. Los títulos se ajustan a la ventana.
- **Privacidad antes de instalar.** El aviso se muestra en texto plano y conserva las direcciones
  web, las rutas y las advertencias de la guía. Podés volver a leerlo antes de elegir el destino.

## [4.11.4] - 2026-12-23

- **Instalación en Windows.** El asistente muestra el aviso de privacidad y rechaza carpetas
  ocupadas, enlaces de directorio y rutas que pasan por un enlace. La descarga de paquetes es
  optativa.
- **Desinstalación.** El desinstalador conserva la base de Nexus, archivos agregados y cambios
  locales. Elimina las dependencias administradas por pnpm y los archivos originales sin cambios.
- **Migración desde 4.11.3.** Antes de desinstalar esa versión, cerrá el stack y verificá una copia
  externa de la carpeta completa. Su desinstalador elimina todo el contenido.

## [4.11.3] - 2026-12-23

- **Windows.** El primer arranque y la reparación instalan las dependencias fijadas antes de cargar
  las herramientas del stack. Ambos verifican la configuración de la distribución e inicializan
  Nexus.
- **Desinstalación.** El desinstalador limpia las rutas largas de pnpm antes de retirar el programa.

## [4.11.2] - 2026-12-23

- **Proveedores.** Retiramos el configurador de LiteLLM para Kilo Code y Bedrock. El stack ya no lee
  las variables de esa integración. Si usabas el configurador, revisá la conexión de tu editor antes
  de actualizar. La actualización conserva los archivos personales de configuración.

## [4.11.1] - 2026-12-23

- **Alertas.** Retiramos el canal de Telegram. El monitor ignora las variables del bot aunque sigan
  presentes en el entorno. Los demás canales conservan su configuración.

## [4.11.0] - 2026-12-23

- **Instalador de Windows.** El paquete incluye solo la configuración de distribución y omite las
  rutas personales del servidor de archivos de OpenCode.
- **Consumo en Codex.** Cada conversación lleva su propia cuenta de tokens y recibe sus avisos de
  consumo por separado.
- **Actualizaciones.** El monitor permite programar una revisión diaria con
  `npm run upwatch:register` en Windows. Los avisos indican qué cambió en las fuentes supervisadas.
- **Detección de secretos.** El análisis reconoce las sumas de verificación completas de pip y evita
  confundirlas con identificadores de aplicaciones de Facebook.

## [4.10.0] - 2026-12-18

- **Selección de modelos.** El enrutador considera las capacidades, el costo y el contexto
  disponible. Si dos opciones empatan, usa evidencia local de consumo para ajustar la elección.
- **Continuidad.** Los recordatorios tienen en cuenta la actividad de cada conversación y sugieren
  cuándo preparar un resumen para continuar en otra sesión.
- **Verificación.** Las sondas automáticas se limitan a modelos locales. Los informes diferencian la
  configuración declarada de las observaciones de uso.

El instalador de Windows incluye el código de distribución y su archivo de verificación SHA-256 se
publica junto al ejecutable. Las aplicaciones privadas se distribuyen por separado.

## [4.9.0] - 2026-12-16

### Herramientas y búsqueda

- La búsqueda reconoce más consultas en español y muestra las guías y operaciones disponibles. Se
  pueden consultar los parámetros de una herramienta MCP sin ejecutarla.
- La vista previa de delegación muestra el modelo recomendado antes de enviar una tarea. Las tareas
  editoriales compatibles con Astra pueden usar Codex Desktop.

### Correcciones

- Las pruebas de navegador suman los resultados de todos los perfiles y detectan fallos aunque el
  proceso termine con código cero.
- La lectura de sesiones de Codex descarta los avisos repetidos cuando el consumo acumulado
  permanece igual. La corrección se aplica a registros nuevos.
- Los archivos de bloqueo de producción afectados ahora usan semver 7.8.6.

## [4.8.2] - 2026-12-14

### Seguridad

- Actualización de consumidores antiguos de glob en el workspace y wpp-bot, con locks regenerados y
  compatibilidad de ExcelJS, archiver y caché comprobada. La auditoría no acepta excepciones de
  advisories.
- GV Connect privado: Chatwoot 4.20.3 / Rails 8.1.4.1, dependencias Ruby y frontend corregidas,
  migración de esquema explícita, conservación de datos y rollback aislado verificados. Imagen final
  sin vulnerabilidades detectadas por Trivy en la base consultada el 14/12/2026.

## [4.8.1] - 2026-12-14

### Correcciones

- OpenCode: aislamiento del canon y calificación de subagentes con evidencia nativa.
- Modelos: retiro de proveedores descartados y herencia del modelo del orquestador; proveedores
  locales como última opción según sus capacidades registradas.
- Arranque: creación y retención de checkpoints con límites independientes de 30 s; vínculo de
  sesión Codex/Engram confirmado tras reinicio.
- Verificación acotada a aplicaciones modificadas o consumidores afectados.
- Dependencias: cross-spawn 7.1.1, unzipper 0.12.5 y css-what 8.1.0; wpp-bot actualiza consumidores
  compatibles de glob. Chatwoot y glob 7 conservan excepciones de seguridad autorizadas y visibles;
  no se afirma su corrección.

## [4.8.0] - 2026-12-01

### Highlights

- feat(cache): `NORM-CACHE-001` con la gestion de cache en 3 capas; el puente MCP gana un cache
  read-only de key exacta, deny-by-default y metricas visibles en `mcp:usage`; se retiran las 4
  capas semanticas huerfanas (-975 lineas) y el response cache semantico deja de auto-activarse
  (operaba en perdida).
- feat(models): router y cadenas de fallback alineados a la matriz medida con liveness enforced; el
  substrate deja de fabricar UNKNOWN eterno en el probe de inferencia; los creditos free de OpenCode
  quedan verificados como del cliente; OpenCode 2.4.2 hereda la sesion y se retiran 43 pins
  anulados; Qoder CLI calificado con recibo exacto y Kimi CLI diagnosticado a nivel cuenta/modelo.
- feat(errores): politica de errores con ratchet de catch silencioso (`errors:check`) y `json-io`
  como lector JSON de disco con tres contratos explicitos; `scanSource` determinista sin regex
  ambiguo; baseline de prepush acotado a tooling del stack; un solo runner para `tests/unit` con
  guard contra specs que ningun suite ejecutaba.
- feat(publicacion): readback post-push — el recibo es el arbol que el remoto sirve;
  `release:manual` construye el instalador NSIS cuando esta disponible y el verificador usa GET de 1
  byte.
- feat(design): homologacion visual VERIFICADA con capturas renderizadas de 17 apps nativas y 22
  superficies en verde con el gate del registro unico; las apps cliente quedan explicitamente NO
  homologadas con definiciones propias; nuevo `visual:sweep`; copias stale del shell homologadas al
  canon GV; topbar y mobile del web-dashboard corregidos; CSS legacy eliminado; deuda i18n de
  archify cerrada (es/en/pt).
- feat(kops): release 0.24.0 con costos verificados al 2026-11-29 y seed convergente (de insert-once
  a convergencia total); respaldo diario automatizado y runbook de mantenimiento; vista wiki
  exportable a Obsidian; curacion del inbox de knowledge-base con supersede por fecha de export.
- feat(deadcode): knip ve los spawns por ruta (ratchet 801→585) y se elimina el submodulo huerfano
  del lsp-server; spawn de process-cleanup corregido a su ruta real.
- feat(malabis): los datos operativos de la tienda (pedidos, favoritos y metricas de visitas) pasan
  a una SQLite propia de la app (`malabis.db`) con importacion one-time desde los JSON legados; el
  catalogo sigue en JSON. Cierra el pendiente "migrar a Nexus": la app es dueña de su base, misma
  convencion que gv-analytics.
- fix(security): `secret-scan` deja de marcar falsos positivos de contexto y las
  migraciones/ejemplos de kops no llevan identificadores S3 literales.
- feat(tokens): desglose por fuente cuando la metrica salta anomalamente; spike-guard sin
  reentrancia y con spawn nativo.

### Changes

- Detalle completo: `git log v4.7.1..v4.8.0 --oneline` (el tag v4.8.0 se crea con esta publicacion).

## [4.7.1] - 2026-11-26

### Highlights

- fix(mcp): los hosts MCP entran a codegraph con `node <entry>` en vez del shim `.cmd` (Qoder,
  MiniMax y ZCode ya no abren un `cmd.exe` por conexion) y `hidden-spawns` audita tambien las
  configs MCP declaradas.
- fix(session): el observador de flashes deja de fabricar el ruido que investiga — sondas por lote,
  `conhost` contado como ruido, filtro de hijos propios y el autostart ya no lo lanza (diagnostico a
  pedido: `windows:flash-watch` / `ghosts:watch`).
- feat(gates): `NORM-WINDOWS-001` (diagnostico sin ventanas) y `hidden-spawns` audita scripts
  Windows versionados: `Start-Process` sin `-WindowStyle Hidden` y `start` sin `/B` fallan el gate.
- fix(resilience): el circuit `agent_delegation` respeta el presupuesto del request (hasta 390 s en
  editorial) en vez de cortar a 120 s; la ruta editorial local vuelve a poder completar y el probe
  de operabilidad deja de reportar `broken`.
- fix(routing): ningun default de ruta es local. El editorial y `claim-evidence` usan la familia
  Codex (`gpt-5.6-luna`; medido: el substrate opencode no entrega con modelos free por CLI) con el
  local solo como ultimo recurso explicito, y `routingRules` del health registry deja de declarar
  Ollama como primario; el error del substrate ahora viaja en el recibo. Causa raiz del drift:
  `model-enforcer` y `model-fallback-runtime` elegian "el primer candidato" sin distinguir nube de
  local y reescribian Ollama como primario en cada arranque; ahora los barridos automaticos solo
  eligen local si no queda ningun candidato nube sano, conservan el preferido salvo evidencia
  negativa vigente y, con la cuota gratuita agotada, pasan al `substrateModel` cloud declarado
  (`gpt-5.6-luna`) antes que al local. La evidencia de inferencia deja de cruzarse entre providers
  para ids bare (la de `opencode-go/gpt-5.6-luna` descalificaba al `gpt-5.6-luna` de Codex CLI), y
  la copia de sesion de OpenCode solo se alinea a modelos que OpenCode puede servir.
- chore(session): artefactos generados y resumenes de sesion.
- chore(kairos): se homologa la rama `resume-agent-work` — puente nativo de adjuntos Android (APK
  debug 1.2.1), workflow de calidad Android y verificacion de release en docs; queda un solo
  worktree y `main`/`develop`/origins en el mismo SHA.

### Changes

- Detalle completo: `git log v4.7.0..v4.7.1 --oneline` (el tag v4.7.1 se crea con esta publicacion).

## [4.7.0] - 2026-11-25

### Highlights

- chore(repo): purga de documentos cerrados (planes completados, zondeos, auditorias puntuales,
  snapshots de estado e informes de validacion) en `docs/`, `reports/` y raices sueltas; los
  documentos que siguen se indexan en sus hubs, y `config/documentation-governance.json` se elimina
  por ser configuracion huerfana sin lector ni gate.
- chore(apps): TubeMaster eliminado por decision del owner (app, runtime, registro de apps, MCP,
  adaptador del Command Center y feature doc); no queda referencia operativa.
- chore(docs): Alexandria se conserva completa y versionada como trabajo en curso para Khorall.
- feat(gates): SDD gate bloqueante en CI con `--enforce` y tres gates locales cableados pre-push
  (`gates:stats:check`, `validate-all` de schemas, ratchet de launchers).
- fix(processes): `windowsHide` en los spawns que faltaban (censor, graphify, gv-mp,
  migration-runner, chaos, escaner de launchers) y `.next/.turbo/coverage` sin falsos positivos.
- fix(telemetry): `token-status` vuelve a atribuir la sesion de la herramienta; health-check cuenta
  las skills indexadas sin descartar por id.
- feat(ops): politica de retencion declarada para los cinco directorios `.runtime` sin regla y
  barrido diario reutilizando el escaneo; backups de Nexus podados tambien por bytes.
- fix(publish): el mirror usa la credencial de `gh` sin tokens de entorno y usa el rechazo GH013
  como evidencia del scope.
- fix(resilience): el cache semantico registra sus hits y respeta `tenant_id`.
- feat(skills): auto-sync del registry derivado ante cambios de canon; el motor de evolucion lee la
  evidencia real de uso (Nexus `skill_usage`).
- fix(watchtower): heal del Command Center, confianza en inferencia fresca, lector de steps lazy sin
  autojuicio y health probes que ya no consumen el anti-loop.
- chore(canon): indice ADR regenerado (39), indice real de `config/` (enforced vs deuda) y tokens de
  diseno alineados a `#06B6D4` del brand canon.

### Changes

- 121 commits desde v4.6.0 (2026-11-21). Lista completa: `git log v4.6.0..v4.7.0 --oneline`.

## [4.6.0] - 2026-11-21

### Highlights

- feat(canon): herencia de modelo como contrato en ambas direcciones, con enforcement en tres
  cadencias (canon-restore fase 0 en autostart, watchtower detect-only a mitad de sesion, guard
  restaurado desde HEAD) y subagentes OpenCode pineados a un modelo `tools`-capable porque 2.3.0 no
  hereda el del orquestador (NORM-OPENCODE-001).
- feat(mcp): server `stack` registrado en el canon (registry, politica por superficie y demand map)
  con la politica alineada al uso medido por superficie.
- feat(gates): `decks-facts-drift` en pre-commit, NORMATIVA-BACKUPS-DOCUMENTOS operable, orphan gate
  promovido, evals de orquestacion (22 casos) con ADR-0034 routing en espanol y evidencia fresca, y
  `models-alignment` con estado INDETERMINADO distinguible.
- feat(smokes): campana P3 completa — las 28 apps declaran su smoke con linea de base honesta.
- feat(installer): plan firmado en el bootstrap (`--dry-run` serializa plan+hash, `--accept-plan`
  niega planes stale).
- feat(ops): observador pasivo de flashes de consola y step `uncommitted-actor-inventory` que
  clasifica obra ajena sin commit antes de operar.
- feat(security): ADR-0027 + HITL cableados a la ruta real de delegacion (policy gate fail-closed).
- feat(censor): rubrica 4.7 con la firma medida de la plantilla viva.
- fix(sia): el CLI documentado ahora ejecuta su accion posicional y falla cerrado en `status`.
- fix(test): tres fallos reales de la suite resueltos; `run-unit-node-tests` 1739/1739.

### Changes

- 104 commits desde v4.5.0 (2026-11-19). Lista completa: `git log v4.5.0..v4.6.0 --oneline`.

## [4.5.0] - 2026-11-19

### Changes

- feat(gates): orphans promoted a enforced en pre-push (decision owner) + dec...
- docs(features): ola 3f - historial de absorciones verificado, registro de r...
- docs(reference): archivo decisiones de NO-absorcion del backlog historico +...
- docs(reference): fronteras de modulos canonicos + registro de capacidades e...
- chore(mcp): elimina 3 modulos muertos verificados (gateway mcp-native sin c...
- refactor(mcp): unifica hubs - elimina mcp-native/mcp-gateway (0 consumidore...
- docs(features): ola 3e - mapa de superposicion, apps audit y consolidacion ...
- refactor(trust): consolida trust-layer en sus canones - probe de GateGuard ...
- chore(tools): elimina cache sin cablear tras medicion (consumidores one-sho...
- chore(reports): evidencia final del drill de recovery (regenerado por la co...
- chore(gitignore): runtime-e2e de sesiones de test e2e es generado (a03c454c5)
- docs(features): ola 3d - investigacion de ventanas fantasma y watcher foren...
- feat(ops): watcher de ventanas fantasma - captura forense (pid/comando/padr...
- docs(features): ola 3c - validacion profunda por capa (obsolescencia, nexus...
- test(censor): smoke funcional 29/29 offline - mock de /api/page a nivel de ...
- chore(core): elimina 6 huerfanos verificados (solo menciones historicas) + ...
- fix(tools): lista candidatos y consumidores por separado - los tests que im...
- feat(tools): gate de huerfanos con indice ampliado a CI, READMEs y configs ...
- docs(features): continuacion de ola 3 - pendientes cerrados, gate de huerfa...
- feat(tools): gate advisory de modulos huerfanos con indice ampliado (leftho...
- feat(tools): gate de modulos huerfanos (advisory) + elimina 2 huerfanos ver...
- fix(multi-tool): compareSkillTrees degrada con gracia ante race con sync - ...
- chore(core): elimina session-orchestrator.ts - modulo fantasma sin importer...
- docs(features): ola 3 de auditoria integral nocturna - hallazgos, fixes y p...
- chore(adaptacion): reflow de normas aprendidas, recalculo de token-summary ...
- docs(alexandria): guia de migracion buyflow khorall + registro del piloto D...
- feat(censor): rubrica 4.6 v2.1 - columnas/obligatorias opcionales, vista de...
- fix(spawn): gv-mp y azure-delegator migran a run-command (npx interno roto ...
- docs(session): diagnostico del push bloqueado por la alerta de dependabot (...
- fix(security): parchea minimatch (GHSA-g3hv-75wg-m249) y desbloquea el push...
- feat(mcp): el probe de operabilidad queda automatico en el arranque de sesi...
- fix(mcp): un fallo unico no se declara roto - la sonda se reintenta (761c3f...
- fix(test): la re-medicion de codegraph dependia del estado de la maquina (a...
- feat(mcp): cuarto eje de verificacion - operable (preflight + sonda real) (...
- fix(mcp): la auditoria de uso senalaba diseno como deriva (28ce15a41)
- feat(mcp): mapa de demanda task->servidor y cierre del gap de capacidades i...
- feat(watchtower): frescura relativa del índice codegraph — el guardia anti-...
- feat(mcp): puente para usar los MCP a demanda sin precargarlos (e8626514f)
- feat(release): mutation score gate en pre-release (NORMATIVAS-TESTING §7) (...
- feat(watchtower): sub-check 'remeasure commitment' y protocolo --record (b5...
- docs(auditoria): cierre verificado de la ronda de skills, MCP y Docker (5f5...
- fix(watchtower): el check de codegraph mide una sola superficie (d0cf82436)
- test(codegraph): rama permanece con transcript fabricado y exclusiones stry...
- fix(skills): gv-taste-loop entra al presupuesto de metadata del host (dac4b...
- fix(autostart): el step de observacion de clientes no podia llegar a termin...
- fix(gates): la coherencia de codegraph y el alcance de stryker (8529ca06f)
- docs(design): hero-first en gv-taste-loop y tiers Floor/Reflex/Finish en ga...
- feat(codegraph): re-medición nativa + gate de mutación para contratos de po...
- chore: refresh de artefactos de runtime (tokens, metricas, normas adaptativ...
- docs(auditoria): registrar el cierre de la ronda de skills, MCP y Docker (3...

---

## [4.4.0] - 2026-11-13

### Changes

- docs(presentations): sync presentation pages with current stack facts (9fa3...
- fix(security): patch hono node server and ratchet deadcode baseline to 806 ...
- fix(tools): equalize multi-tool token consumption and modernize tool config...
- docs(marketing): produccion resuelta — Pixabay suficiente, Pexels con emisi...
- feat(shorts): desbloqueo E2E del pipeline de video — 4 fixes (befabb8d2)
- feat(marketing): demo 3min de GV — guion + copy pack + fix modelo Gemini (4...
- fix(content-os): short-video generativo no exige asset en DRAFT (7401e7a06)
- fix(sync): neutralizar workflows sin scope en vez de fallar el push (GH013)...
- docs(public): quickstart con plan firmado en el README del mirror (bd8e4770c)
- fix(session): marcar sessions.status terminal al cierre (alimenta eval) (f8...
- feat(quickstart): registrar apply en Nexus events (observabilidad) (e6c80a219)
- docs(absorption): cerrar backlog per-role tiers con medicion Nexus (b9ca91a4e)
- feat(quickstart): bootstrap de máquina limpia con plan firmado (slice 2) (d...
- chore(telemetry): snapshot auto-generado del stack (norm-learner, token sum...
- fix(diagram-design): ruta resolvible de verify-geometry.py en SKILL.md (4a2...
- feat(cli): gv quickstart con plan firmado (accept gate SHA-256) (d69cd0b7c)
- docs(absorption): gentle-ai v4.4.0 + rsc-harness v4.1.5 (d6d6978f5)
- fix(alexandria): verificar la demo por líneas (5e222826c)
- docs(alexandria): registrar verificación de Kuiper LEO (5158787ea)
- fix(alexandria): estabilizar evidencia Jira entre consultas (6e79aba44)
- fix(alexandria): nombrar Descripción a la primera sección (373f9de31)
- feat(alexandria): seleccionar filas Jira con reglas editoriales (fcd3d9679)
- feat(alexandria): versionar candidata editorial Rovo v4 (147e40929)
- feat(gates): informar alcance de apps antes del push (e80be1316)
- test(gv-agenda): aislar búsqueda de la recarga de la PWA (d743db6a9)
- docs(alexandria): registrar entrega y normativa documental (2590bfadf)
- docs(alexandria): definir selección Jira y mantenimiento editorial (585de57df)
- docs(alexandria): alinear MVP editorial y ficha de Confluence (2ee8c07ab)
- docs(alexandria): incorporar ficha OTT y criterios de publicación (1098912a3)
- fix(vanguard-connect): actualizar Rails a 8.1.4.1 (ad7119376)
- docs(stack): incorporar referencias de frontend y evaluacion (55b9837af)
- fix(vanguard-connect): versionar fuentes de construccion Docker (e7afbfe1b)
- fix(tools): diagnosticar timeout de calificacion OpenCode (ac81d17e8)
- docs(alexandria): preparar sondeo OTT previo al MVP (ca5c43664)
- fix(gates): tolerar arranque lento de OpenCode en pre-push (f1350823a)
- docs(alexandria): entrega propuesta gerencial para Khorall (56a2334a5)
- feat(gates): los checks fallidos del pre-push dejan su output completo en ....
- feat(ops): el auditor acepta limitaciones declaradas; .atl queda aceptada e...
- feat(gates): los checks CI del dashboard corren tambien en local (espejos a...
- fix(vanguard-connect): nokogiri 1.19.7 y omniauth 2.3.1 en el lock (4 alert...
- chore(session): artefactos pasivos del cierre 2026-11-11 (ef1cf5e53)
- chore(ops): ignorar lock files de Office (~$*) que disparaban el tree-fence...
- fix(tests): la regex del acta de rovo-pilot tolera el padding de prettier (...
- fix(gv-agenda): el test de busqueda global no debe fallar por contencion de...
- fix(ops): los topes de .runtime están confirmados -> informar, no escalar (...
- feat(apps): registro unico de apps + dos centros de comando separados (3e5e...
- fix(ops): aviso de retencion estable + edad no negativa + espejo local del ...
- feat(ops): la retencion de .runtime AVISA al owner cuando la decision es su...
- feat(ops): politica de retencion de .runtime + gate de comandos de arranque...
- fix(tests): el test de provenance no puede ensuciar el árbol (frenaba el pu...

---

# Changelog — Gentle-Vanguard

## [Unreleased]

## [4.3.0] — 2026-10-19 — Presencia pública unificada y distribución verificable

- Web corporativa y Academy bajo un mismo sitio, catálogo paginado, chrome compartido e identidad y
  movimiento accesibles. Una entrada en Command Center.
- Gate obligatorio de ocho comprobaciones sobre el export exacto; métricas externas desactivadas por
  defecto y CRM limitado a activación explícita/loopback.
- Canon y documentación HTML actualizados; auditoría por app reproducible.
- Bootstrapper: shared y adapters incluidos; documentación privada/estado excluidos; procesos
  ocultos y errores propagados. Node 22.18+ y pnpm 11+.
- Núcleo público compilable sin apps privadas; generación de video y apps operativas permanecen
  privadas.
- CI de Actions no ejecutada por restricción de facturación/límite de cuenta. Las pruebas locales no
  certifican toda la flota.

## [4.2.0] — 2026-10-07 — Release operativo, bots de cliente y distribución pública

### Nuevas capacidades

- **Bots WhatsApp de cliente**: `apps/wpp-bot` incorpora adaptador WhatsApp Cloud API de Meta como
  par del adaptador Twilio, con firma `X-Hub-Signature-256`, handshake GET, dedupe de redeliveries y
  clasificación de errores reintentables vs fatales. La demo de viandas valida 5 flujos de familia,
  comandos internos del comedor y handoff por área.
- **GV Agenda/Kairós**: modo local-first, recurrencia, PWA/Android, auto-recarga controlada en
  `controllerchange`, topbar canónica y operación sin emprendimientos.
- **Content CMS + gv-shorts**: pipeline de shorts con Whisper, subtítulos quemados, TTS con
  failover, providers de publicación, OAuth/credenciales y cola multi-plataforma.
- **Voice Studio**: app nativa para storage, integración con shorts y sidecar HTTP.
- **Stack MCP server**: 6 herramientas nativas para operar el stack desde MCP.
- **Academy/Portal**: cursos y productos nuevos, certificados verificables server-side, recuperación
  de contraseña local-first y mejoras de visibilidad en Academy.

### Cambios operativos

- **Release público**: READMEs privado/público actualizados con marco explícito de información,
  frontera de publicación y benchmark contra Gentle-AI y Agent Kit.
- **Sync público**: `sync-to-public` endurecido con destino explícito, guardias de repo de marca vs
  repo de distribución, normalización de `.gitignore`, `packages/shared` y limpieza de artefactos
  internos.
- **Installer**: distribución Windows regenerable con `Gentle-Vanguard-Setup-4.2.0.exe` y SHA-256
  recalculado.
- **Upgrade nativo**: `npm run upgrade` agrega snapshot del árbol sucio, `pull --ff-only` y
  post-upgrade con gates.

### Seguridad y calidad

- Parches y overrides para advisories transitivos (`js-yaml`, `fast-uri`, `source-map-js`,
  `proxy-addr`, MCP SDK/sharp según árbol instalado).
- Prepush/quality gates con auditoría por app, ratchets de deadcode, property-based tests,
  frozen-candidate RDD y verificación de distribución pública.
- Homologación visual GV v2.1.0 propagada a apps, assets, PWA manifests y brand kit con tests
  anti-regresión.

### Benchmark 2026-10-07

- **Gentle-AI**: superior como producto público/configurador de agentes y comunidad; Gentle-Vanguard
  supera en operación completa, apps internas, observabilidad, tokens, delivery y control local.
- **basdonax-ai-agentkit**: excelente referencia de WhatsApp/Chatwoot, handoff humano, buffers,
  memoria, selector de modelos y manejo de costos Meta. Compatible como benchmark funcional; no se
  absorbe como dependencia porque la estrategia GV es stack propio, TypeScript-first y determinista.

### Verificación

- `npm run gv:installer` generó `dist/Gentle-Vanguard-Setup-4.2.0.exe`.
- SHA-256: `770c8d82021daf960866ed2eb3a7f49b28d8a5f5e4b17930934e8c8f92943426`.
- `npm run release:verify-dist:offline`: 3 ok · 0 fallidos · 2 omitidos por modo offline.
- `npm run validate:stack:quick`: 14/14 PASS.

## [4.1.0] — 2026-09-29 — Portal de Cliente, fan-out de ventas y canon de marca

### Nuevas capacidades

- **Portal de Cliente GV** (`apps/academy-portal/`): donde entra quien compró y ve sus cursos,
  ebooks y toolkits, con historial de compras. Acceso por email (scrypt) + sesión en cookie HttpOnly
  con el sessionId hasheado en BD; la identidad sale siempre de la cookie, ningún endpoint acepta un
  `studentId` del cliente. DB propia y multi-tenant (`tenant_id` con índice LEADING), sin compartir
  con el CRM ni con Nexus. 100 tests.
- **Fan-out de la cola de ventas de mp-bridge** por consumidor: el ack era destructivo y global, así
  que un segundo consumidor habría Competido con el CRM y ambos habrían perdido ventas. Ahora cada
  consumidor tiene su clave y su ack, y el ack rechaza con 400 las claves de otro consumidor. El
  poller del CRM no cambia ni una línea.
- **`externalReference` v2** (`gv_<tier>_<slug>_<epochMs>_<rand>`): hasta ahora solo viajaba el
  tier, y por eso el webhook del CRM grababa `product_type: 'other'` y era imposible responder "¿qué
  compró esta persona?". Los 95 botones de compra de la landing llevan `data-slug`, generado contra
  el catálogo real y verificado (0 slugs inventados). El formato legacy convive: las ventas ya
  hechas siguen importando.
- **Auditor de contenido duplicado** (`apps/academy-landing/scripts/audit-duplicates.ts`): mide la
  huella de cada producto (shingles de 5 palabras, Jaccard + containment) excluyendo título y
  descripción, porque esos campos sí pueden parecerse entre productos del mismo tema. Resultado
  sobre los 53 productos: máximo 0.0229 de similitud — no hay contenido duplicado, y los pares más
  cercanos (`ia-estudiantes`~`ia-estudiantes-pro`) son texto genuinamente distinto. Es la regla de
  negocio del owner verificada por máquina.
- **Motor de recomendación y upsell** (`recommend.ts`, 22 tests): reemplaza los `UPSELLS` fijos por
  ofertas derivadas del catálogo real, con motivo trazable en cada sugerencia, filtro de precio
  razonable y regla de los 3 toques (no insistir a quien ya rechazó dos veces).

### Correcciones

- **Wordmark homologado en las 10 apps.** La causa era el shell inyectable de design-hub, que
  generaba el wordmark sin el espacio: toda app que lo usaba heredaba "GentleVanguard". El commit
  previo lo había propagado sin verificarlo y dejó 4 variantes circulando. El canon queda fijado en
  un test que recorre `apps/` y falla si reaparece cualquiera de ellas, si vuelve Space Grotesk, si
  el peso deja de ser 700, o si dos apps usan marcado distinto.
- **Flip-flop de marca Poppins/Space Grotesk:** `config/brand.json` es la fuente de
  `assets/tokens.*` y seguía con la fuente vieja, así que regenerar revertía Poppins en silencio.
  Además el pipeline descartaba el stop `mid` del gradiente oficial: salían 2 paradas donde el
  monograma tiene 3.
- **4 vulnerabilidades transitivas** (2 high en `fast-uri`, 2 moderate en `ip-address`, vía el SDK
  de MCP): los overrides de `pnpm-workspace.yaml` estaban justo por debajo del parche. Verificado en
  el árbol real instalado.
- **`sync-to-public` publicaba al repo equivocado en silencio:** `publicRepoSlug` se parseaba y
  nunca se usaba; el push iba a `git push origin` a ciegas. Además el flag solo aceptaba
  `--flag valor`, así que `--public-repo-slug=otro` caía al default. Y al hacer el destino explícito
  apareció el riesgo de mandar el stack a la landing: ahora hay guardia dura (exit 2) y el default
  es el repo de distribución.
- **Dos descargas gratis rotas en producción** (404) y `covers/covers/` duplicado en el repo
  público.

### Verificación

typecheck, lint y `prepush:gate` 12/12. Tests: portal 100 · worker 14 · poller CRM 3 · landing 38 ·
design-hub 11. Un test que rompe el wordmark a propósito para confirmar que falla (2 de 11) y pasa
al restaurarlo (11 de 11).

### Pendiente para 4.2.0

Los certificados de la academia siguen siendo inservibles: hash determinista generado en el browser
y verificado contra el `localStorage` del mismo dispositivo, sin registro en servidor ni PDF. El
algoritmo es público, así que un código se puede fabricar. Y los ebooks/toolkits siguen siendo
accesibles sin pago, porque son markdown embebido servido sin comprobación.

## [4.0.0] — 2026-09-01 — Stack Consolidado

### Hitos

- Absorción gentle-ai v2.5.0: continuations end-to-end, ack-before-burn, path-identity, typed
  refusals, capabilities.
- Design system GV v1 (css canonico, re-skin 6 apps, logo oficial, i18n es/en/pt dual-theme).
- Apps local-first desacopladas del repo del stack (git propio por producto).
- Nexus DB movido a `src/database/nexus/` (stack-tracked; dashboard usa re-export shims).
- Command Center: power widget en todas las apps; Prompt Studio v2 standalone; CMS F2.

### Seguridad

- CVE-2026-39824 purgado (golang.org/x/sys v0.36.0 en go.sum).
- Deps: setup-node v7, pnpm/action-setup v6, codecov v7, js-yaml 5.3.0.

### Limpieza

- PRs dependabot obsoletos cerrados, ramas stale eliminadas, deployments github-pages eliminados.
- Dockerfile/compose simplificados a imagen MCP-only; CI completamente verde.

### Added

- **Process Hygiene (reaper nativo)**: `src/core/process-hygiene.ts` — detección y limpieza de
  basura de procesos por clase (duplicados con keeper pidfile/port, one-shots colgados >15min,
  daemons envejecidos >24h reciclados solo si autostart los re-spawnea, pidfiles stale, chrome
  headless residual). Integrado: paso fase-1 del session-autostart (antes de los lazy daemons),
  check + autoheal del watchtower (96 checks / 22 componentes) y sweep en session-close (5.3b).
  Comandos: `npm run process:hygiene` (dry-run) / `process:reap`. Reporte en
  `.runtime/process-hygiene-report.json`. 10 tests unitarios sobre la capa pura.
- **SDD Research Lane**: `src/sdd/sdd-research.ts` — artefacto versionado
  `gentle-vanguard.sdd-research/v1` ligado al caso SDD (`.sdd/<feature>/RESEARCH/`): búsqueda +
  grading CRAG/BM25 determinista, veredicto y confianza por pregunta, scaffolds de mapeo
  claim→fuente y contradicciones para la capa agente, fail-closed sin caso existente, observación
  engram best-effort. PROPOSE (sdd-pipeline) cita la evidencia automáticamente. Comando ZCode
  `/sdd-research` + skill sdd-lifecycle Phase 2.5 (sync a zcode/codex/minimax). 7 tests unitarios.
- **RDD retention**: acción `prune` en `src/rdd/rdd-core.ts` (lazy step del autostart) — elimina
  workflows terminales >30d y CIERRA en evento terminal las reviews estancadas >30d (lecciones de
  gentle-ai #1656 y v2.5.0-rc.1). Nunca toca disable-log.jsonl ni el flag DISABLED. 5 tests decoy.
- **Academy**: track `automatizaciones` registrado (8 lecciones recuperadas — el contenido y el i18n
  existían pero no estaba cableado), +2 lecciones en workflows (RDD y la revisión 4R; SDD con TDD,
  BDD y RDD), +5 términos de glosario (4R, BDD, Code review, RDD, TDD). Ahora 9 tracks / 85
  lecciones / 120 términos.

### Fixed

- **process-lock-manager.isProcessAlive**: tasklist devuelve exit 0 aunque el PID no exista — ahora
  parsea el CSV (los locks stale nunca se detectaban).
- **token-ingest daemon**: ahora registra `.runtime/token-ingest.pid` y lo limpia en SIGTERM/SIGINT
  (antes era el único daemon sin tracking, acumulándose por días).

- **src/ por dominios (F2.2) — 8 dominios**: `src/tokens/` (13), `src/retrieval/` (3),
  `src/compression/` (3), `src/web/` (6), `src/research/` (2), `src/design/` (3), `src/humanize/`
  (2), `src/planning/` (3) — ~120 referencias actualizadas (scripts npm, configs de pipeline, hooks,
  docs, tests), grafo regenerado tras cada move.
- **Sprint A comercial 100%** y **Sprint B drafts** (pricing model con benchmarks, 3 borradores
  legales, landing) en GENTLE_VANGUARD_MASTER/11-SPRINT-B-SELL-ENABLE/.
- **Skills sin duplicación (F4.3)**: 60 duplicadas resueltas (43+7 merges, 60 stubs DEPRECATED, cero
  borrados; 31 descripciones recuperadas del bug de YAML multilinea del migrador); `skills/INDEX.md`
  (263 filas) generado por `npm run skills:index`.
- **Tipado**: 165 `any` eliminados en 45 módulos (218→35, **-84%**). Fix ESM preexistente en
  `model-fallback-runtime.ts` (crasheaba al ejecutarse directo).

- **Graphify nativo**: `src/cli/graphify-build.ts` construye el knowledge graph desde cero (AST
  TypeScript, dos pasadas, resolución de imports, comunidades por label propagation) —
  `npm run graphify -- build|update .`. Grafo actual: 4.435 nodos / 8.500 edges. El workflow
  graphify vuelve a estar ACTIVO (antes dependía de un snapshot externo inexistente).
- **Cache de embeddings por skill**: `skill-embedder.ts` ahora escribe `.atl/ml-embeddings/` (419
  archivos) — el directorio que la watchtower vigilaba sin que nadie lo generara.
- **Umbral de cobertura 30→40%** (lines/functions/statements; branches 30) — baseline real medido:
  62% agregado de src/.

### Fixed (Fase 0/1 — plan de evolución `docs/plans/STACK-EVOLUTION-PLAN-2026.md`)

- **Auto-update integrity**: `releases/latest-version.json` apuntaba a v3.5.0 (URL 404, `sha256`
  vacío). Regenerado contra el release real v3.8.2 con hash verificado del binario publicado.
- **Workspace pnpm**: `pnpm-workspace.yaml` ahora declara `packages:` (apps/_, packages/_); el
  dashboard deja de resolver dependencias por ascenso de directorios (`better-sqlite3` movido a
  `dependencies`).
- **Docker**: imagen runner ya no corre como root (usuario `app` dedicado) y el stage runner no
  instala pnpm innecesario.
- **Repositorio**: purgados artefactos trackeados por error (`.pnpm-store/`, `.local/`, log de
  tests, fixtures de debug en raíz, SBOM commiteado).
- **CI**: gates de seguridad que nunca fallaban eliminadas o activadas de verdad (audit, Trivy,
  pseudo-SAST); workflows duplicados consolidados; matriz Node 22/24.
- **Docs**: cifras caducadas corregidas (Nexus 23 tablas/7 migraciones, watchtower 95 checks/21
  componentes); onboarding reparado (`gv check`, setup TS).
- **Watchtower 95/95**: componente security valida `renovate.json` (política single-bot); daemons
  revivibles; ml-embeddings generado de raíz.
- **Tipado**: singletons DB (`error-memory`, `token-tracker`, `event-sourcing`, `adaptive-router`)
  tipados con `DatabaseManager`; rows de Nexus tipadas en `compare-tokens-sessions`; 16 `any`
  eliminados (quedan 193, erradicación incremental F2.4).

## [3.8.2] — 2026-08-22

### Fixed

- CI: la suite de integración corre con `tsx --test` y globs explícitos de archivos de test.
- CI: el servidor WS del dashboard arranca en el contenedor de integración; tests de API se saltan
  limpiamente si es inalcanzable.
- Deps: eliminado el bloque legacy `resolutions` que rompía el `--frozen-lockfile`.

### Style

- Formateo prettier repo-wide y limpieza de markdownlint.

> Nota: las versiones 3.6.x/3.7.0 no registraron entrada en este CHANGELOG. v3.7.0 fue publicada con
> binario (ver releases del repo público).

## [3.8.1] — 2026-08-20

### Changed

- README principal reorganizado para separar onboarding de la documentación técnica.
- Estrategia de publicación documentada: repositorio privado de desarrollo y distribución pública
  curada.

### Removed

- Configuración Dify/Cline no operativa y referencias Dify de los fallbacks de modelos.

### Security

- `gentle-vanguard` pasa a privado; `gentle-vanguard-public` permanece como superficie pública.

## [3.8.0] — 2026-08-18

### Content Operations Engine (Native TS, Offline-First)

- **Content Operations Engine**: `src/content-operations/` — manifest como fuente de verdad, state
  machine (`DRAFT → VALIDATED → PACKAGED → REVIEW → APPROVED → PUBLISHED → MEASURED`,
  `FAILED → DRAFT`), validación contra registry de plataformas, empaquetado idempotente
- **CLI**: 8 comandos (`list`, `validate`, `prepare`, `status`, `report`, `transition`, `export`,
  `help`) + npm scripts `content:*`
- **Manifest real**: `content/operations/master-manifest.json` — 21 jobs del sprint de lanzamiento
  `GROWTH-EXPERIMENT-001` (18/08 → 01/09/2026, 6 plataformas)
- **Assets**: 21 PNGs dimensionados por plataforma en `docs/presentations/social-assets/`
- **Registry**: `config/content-operations/platforms.json` — 11 plataformas con capacidades
- **Docs**: `docs/operations/` (engine, directive, integration status) + **ADR-0018**
- **Tests**: 15 unit tests (state machine, registry validation, idempotencia, manifest real)
- **README + QUICK-COMMANDS**: sección Content Operations con comandos `content:*`

### Distribution & Homologation

- **main homologado con develop** en `b66073a2` (fast-forward, 0 divergencia)
- **README/README-PUBLIC**: métricas reales v3.7.0 → v3.8.0
- **Auto-update**: fix `ref: main` en workflow (detached HEAD en trigger release)

## [3.5.0] — 2026-08-02

### Native RDD System

- **Risk-Driven Development**: Full native RDD pipeline (`src/rdd/`) — risk-classifier, RDD gates,
  4R review, RDD core, kill switch
- **RDD Normativa**: `rules/RDD-NORMATIVA.md` + `rules/REVIEW-AUTHORITY-THREAT-MODEL.md`
- **Tests**: RDD test suite passing

### Model Provider Healing

- **Auto-Healing**: `src/ml/model-provider-healer.ts` — detects unhealthy models
  (UnsupportedToolCalling, ModelNotFound, AuthFailure, RateLimit, ConnectionError, BadRequest) and
  auto-switches to fallback
- **Health State**: `config/model-health.json` + `.runtime/model-health.json` with cooldown
- **Correction Rule**: `ModelProviderUnsupported` in `config/correction-rules.json` (13 rules total)
- **Watchtower Check**: `model-provider-health` component monitors provider health
- **Pipeline Step**: `model-provider-heal` (lazy, phase 90)

### Web Permissions

- **Orchestrator**: `websearch`/`webfetch` set to `ask` (LOCAL-FIRST policy allows external search
  when user requests it)
- **LOCAL-FIRST-POLICY.md**: Updated with the `ask` mechanism
- **Skill Nudge Fix**: Corrected `skill-nudge` path in pipeline config

### Documentation & Migrations

- **Migration Complete**: All PS1 scripts migrated to TypeScript — removed legacy references
- **Docs Updated**: `DASHBOARD.md`, `CROSS-PLATFORM-SETUP.md`, `CLEANUP-GUIDE.md` — replaced broken
  PS1 commands with real TS equivalents (`npm run db:prune`, `stack:setup`, `gv`, `health:check`)
- **Version Alignment**: VERSION file fixed (was stale 8.0.1, now 3.5.0)

### Metrics

- Health Score: 84 PASS / 1 WARN (expected: kimi-2-5 unhealthy, auto-healed) / 0 FAIL
- Pipeline: 101 steps, 99 enabled, 0 missing scripts
- Dashboard build: OK

---

## [3.4.0] — 2026-07-27

### Stack Optimization & Simplification

- **100% Health Check**: Achieved 82/82 PASS (0 WARN, 0 FAIL) — all components operational
- **Configuration Simplification**: Removed model configs from `opencode.json` — OpenCode handles
  model selection
- **Cloud Dependencies Removed**: Deleted AWS/Azure connectors, hybrid executor — local-only
  operation
- **File Naming Standardization**: Removed versioned filenames (v1, v2, etc.)
  - `metrics-collector-v2.ts` → `metrics-collector.ts`
  - `v264-scripts.test.ts` → `scripts.test.ts`
  - `v284-scripts.test.ts` → `scripts-integration.test.ts`
- **Knowledge Base Sync**: New `src/knowledge-base-sync.ts` — auto-sync Engram to Obsidian vault
- **Auto-Reindex**: Engram auto-reindex every session (lazy step in pipeline)
- **Documentation**: Added naming standards to `docs/architecture/architecture-standards.md`
- **Optimization Summary**: Created `docs/OPTIMIZATION-SUMMARY-2026-07-27.md`

### Standards Established

- No version numbers in filenames (use Git for versioning)
- Local-first architecture (no cloud dependencies required)
- Auto-sync Knowledge Base at session start
- Documented conventions for file naming

### Metrics

- Files changed: 44
- Lines added: +3,999
- Lines removed: -1,798
- Health Score: 100% (82/82)

---

## [3.3.3] — 2026-07-26

### Wave 37.5 — Nexus Identity & Optimization

- **Nexus DB Identity**: Named the operational database "Nexus" — identity manifest, normativa
  (`rules/NEXUS-NORMATIVA.md`), skill (`skills/nexus-database/SKILL.md`), registered in `AGENTS.md`,
  `skill-router.ts`, `SKILL_INDEX.md`, `RECOVERY-NORMATIVA.md`
- **Watchtower Fix**: False positive integrity check — three-state classifier (PASS/WARN/FAIL),
  transient lock detection, auto-checkpoint WAL when WAL > 5MB or WAL > 1.5x DB size
- **Engram Critical**: Marked Engram as CRITICAL (SI) in recovery normativa — persistent memory is
  the stack's historical north
- **WAL Optimization**: Auto-checkpoint reduced WAL from 3.93 MB to 0.61 MB
- **3 ADRs**: ADR-007 (Nexus), ADR-008 (Session Scoring), ADR-009 (Watchtower)
- **CLI Migration**: `src/cli/gv.ts` — TS replacement for `bin/gv.ps1` CLI with commands: check,
  validate, info, list, health, prune, backup, optimize
- **CLI Registration**: `npm run gv` and `npm run cli:gv` in package.json

### Wave 37 — Session Scoring & Stack Tables

- **Phase B**: 4 React panels for stack tables (response_cache, contract_results, skill_usage,
  token_usage) + hook `useStackTables` + i18n entries
- **Phase C**: 5 SQLite metrics + 3 alert rules in dashboard
- **Phase D**: `pruneAll()` in DatabaseManager + `db-prune.ts` + lazy pipeline step
- **Phase E**: Migration 003 `session_scoring` table — CRUD + dual-write in session-scoring.ts
- **Migration 003**: `session_scoring` (12th table) — quality scoring per session

### Wave 34-36 — SQLite Foundation

- **Wave 34**: Stack-wide SQLite database lifecycle — `DatabaseManager` singleton, WAL mode, FK ON
- **Wave 35**: SQLite-backed response cache (SHA256 + TTL + hit_count)
- **Wave 36**: SQLite dual-write for token-tracker, skill-usage-tracker, result-gatekeeper,
  adaptive-router, event-sourcing
- **Migration 001**: Core operational (metric_snapshots, sessions, traces, events, alerts, feedback)
- **Migration 002**: Stack tables (response_cache, contract_results, skill_usage, token_usage,
  routing_rules)
- **Dashboard data API**: SQLite-backed endpoints for all 11 tables

### Stack Infrastructure

- **214 TS files** in `src/` — full PS1→TS migration of all core scripts
- **112 skills** — comprehensive library
- **49 rules** — governance and normativas
- **88 pipeline steps**, 52 lazy (59%)
- **98 watchtower checks** across 11 components
- **21 CI/CD workflows** — lint, typecheck, security, docker, release
- **67 test files** — config, workflows, security, research

---

## [3.3.0] — 2026-07-20

### Dashboard Evolution

- Wave 29: LiveChart always renders mcpSkills+commits, 32-skill registry
- Wave 30: vitest unit tests for LiveChart, jsdom testing infra
- Wave 31: MetricsCard, InfoPopup, AlertPanel tests + engram session close
- Dashboard build: 3.13s, 22KB gzip main bundle

### Infrastructure

- Wave 28: src/ restructured into subdirectories (Core/ infrastructure/ skills/ database/ etc.)
- Wave 27: SessionActivityHeatmap, LiveTraceFeed with filters, ActivityTimeline 24h chart
- SkillHeatmap component — visual skill activity grid with intensity colors

---

## [3.2.0] — 2026-07-15

### Migration to TypeScript

- PS1→TS migration complete for all core scripts in `scripts/`
- `maintenance-watchtower.ts` (834 lines) replaced watchtower PS1
- `health-check.ts` (332 lines), `session-autostart.ts` (168 lines)
- All 21 research Python scripts consolidated into single search_datasets.py
- 108 PS1 scripts deleted after TS migration verified

### CI/CD

- 6 jobs: lint-typecheck, test, dashboard-build, docker-build, python-lint, go-test
- 3 security jobs: gitleaks, secretlint, trivy
- Config consolidation: model-router.json replaces model-routing.json

---

## [3.1.0] — 2026-07-10

### Autonomous Stack

- Session autostart pipeline with 88 steps (52 lazy)
- Maintenance watchtower with 98 checks across 11 components
- Auto-healing: process restart, DB health check, WAL checkpoint
- Auto-learn: auto-norm-learner, self-reflection-loop
- Auto-evolve: skill-evolution-engine, auto-update, auto-optimizer
- Convergence monitor + findings ledger + compact state
- 6 ADRs created (ADR-001 through ADR-006)

### Security

- Security orchestrator with dependency scanning
- Secretlint + trufflehog pre-commit hooks
- Governance pipeline with audit events
- Distributed tracing with OTLP export

---

## [3.0.0] — 2026-07-01

### Initial Foundation

- Project scaffolding with TypeScript strict mode
- PowerShell CLI (`bin/gv.ps1`, `bin/gf.ps1`)
- 112 skills across 20+ domains
- OpenCode + Claude + Copilot compatibility
- Local-first, tool-agnostic architecture

---

Earlier versions (v2.x) are not tracked in this changelog. See git tags for historical releases.
