/**
 * Official company manual (DOCX).
 *
 * The written companion to the three presentation sets: what the company is,
 * what the stack is, how it works, what it optimizes, and how to use the
 * official deck template. Branded with the canon palette and typography.
 *
 * Usage: node build/manual.js
 */

import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  Document,
  Packer,
  Paragraph,
  TextRun,
  HeadingLevel,
  AlignmentType,
  Table,
  TableRow,
  TableCell,
  WidthType,
  BorderStyle,
  ShadingType,
  PageBreak,
  Footer,
  PageNumber,
} from 'docx';

import { CANON, CANON_LIGHT, FONTS } from '../theme/tokens.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DECKS_DIR = path.resolve(__dirname, '..');
const OUT = path.join(DECKS_DIR, 'output');

const C = {
  navy: CANON.bg,
  navyDeep: CANON.bgDeep,
  surface: CANON.bgElevated,
  cyan: CANON.cyan,
  violet: CANON.purple,
  violetSoft: CANON.purpleSoft,
  gold: CANON.gold,
  text: CANON.text,
  muted: CANON.muted,
  faint: CANON.faint,
  lightBg: CANON_LIGHT.bg,
  lightText: CANON_LIGHT.text,
  lightMuted: CANON_LIGHT.muted,
  accentLight: CANON_LIGHT.accentText,
  altLight: CANON_LIGHT.accentAltText,
  onDark: 'FFFFFF',
  onDarkMuted: 'c4cdd8',
  border: 'd8dee9',
  borderSoft: 'e4e9f2',
  headFill: 'eef1f7',
};

const doc = new Document({
  creator: 'GentleVanguard',
  title: 'GentleVanguard - Manual oficial',
  subject: 'La empresa, el stack y el canon de presentaciones',
  description:
    'Manual oficial de la empresa y del stack, y guia de uso del canon de presentaciones',
  styles: {
    default: {
      document: {
        run: { font: FONTS.body, size: 21, color: C.lightText },
        paragraph: { spacing: { line: 300, after: 140 } },
      },
    },
    paragraphStyles: [
      {
        id: 'Heading1',
        name: 'Heading 1',
        basedOn: 'Normal',
        next: 'Normal',
        quickFormat: true,
        run: { font: FONTS.display, size: 38, bold: true, color: C.navy },
        paragraph: { spacing: { before: 320, after: 180 }, outlineLevel: 0 },
      },
      {
        id: 'Heading2',
        name: 'Heading 2',
        basedOn: 'Normal',
        next: 'Normal',
        quickFormat: true,
        run: { font: FONTS.display, size: 25, bold: true, color: C.cyan },
        paragraph: { spacing: { before: 260, after: 120 }, outlineLevel: 1 },
      },
      {
        id: 'LEAD',
        name: 'LEAD',
        basedOn: 'Normal',
        run: { font: FONTS.body, size: 23, color: C.lightMuted },
        paragraph: { spacing: { after: 220, line: 320 } },
      },
      {
        id: 'CAPTION',
        name: 'CAPTION',
        basedOn: 'Normal',
        run: { font: FONTS.body, size: 17, color: C.lightMuted, italics: true },
        paragraph: { spacing: { before: 60, after: 200 } },
      },
    ],
  },
  sections: [
    {
      properties: { page: { margin: { top: 1000, bottom: 1000, left: 1100, right: 1100 } } },
      footers: {
        default: new Footer({
          children: [
            new Paragraph({
              alignment: AlignmentType.CENTER,
              spacing: { before: 60, after: 0 },
              children: [
                new TextRun({
                  text: 'GENTLEVANGUARD  ·  MANUAL OFICIAL  ·  ',
                  font: FONTS.mono,
                  size: 15,
                  color: C.lightMuted,
                }),
                new TextRun({ children: [PageNumber.CURRENT], font: FONTS.mono, size: 15, color: C.lightMuted }),
              ],
            }),
          ],
        }),
      },
      children: [
        /* ---------------- Cover ---------------- */
        new Paragraph({ spacing: { before: 0, after: 0 }, children: [new TextRun({ text: '', size: 2 })] }),
        coverBand(),
        new Paragraph({
          spacing: { before: 260, after: 160 },
          children: [
            new TextRun({
              text: 'Software a medida, automatización e IA aplicada. Diagnóstico sin cargo, propuesta por etapas y precios cerrados por hito.',
              font: FONTS.body,
              size: 23,
              color: C.lightMuted,
            }),
          ],
        }),
        new Paragraph({
          spacing: { after: 320 },
          border: { top: { style: BorderStyle.SINGLE, size: 12, color: C.cyan, space: 8 } },
          children: [
            new TextRun({
              text: 'San Juan, Argentina   |   Versión del stack 4.3.0   |   Documento vigente: noviembre 2026',
              font: FONTS.mono,
              size: 17,
              color: C.lightMuted,
            }),
          ],
        }),
        new Paragraph({ text: 'Contenido', heading: HeadingLevel.HEADING_2 }),
        ...bullets([
          'Quiénes somos: el estudio, el equipo, las líneas de servicio y el modelo comercial.',
          'Qué es el stack: las nueve capas, los agentes, las capacidades y qué optimizamos.',
          'Ciclo de vida de desarrollo: del arranque de sesión a la entrega, con sus validaciones.',
          'Local primero, nube después: dónde vive cada capa y qué base de nube ya existe.',
          'Soporte a áreas y roles: cómo el stack cubre negocio, operaciones, servicio y más.',
          'Qué hemos realizado: desarrollos propios en funcionamiento, con su evidencia.',
          'Ventajas y contras: qué se gana, qué se asume y cómo se compara con no usar nada.',
          'El canon de presentaciones: el toolkit oficial, las reglas de marca y cómo editar.',
          'Contacto: la primera consulta de diagnóstico es sin cargo.',
        ]),
        new Paragraph({ children: [new PageBreak()] }),

        /* ---------------- 1. Company ---------------- */
        new Paragraph({ text: '1. Quiénes somos', heading: HeadingLevel.HEADING_1 }),
        new Paragraph({
          style: 'LEAD',
          children: [
            new TextRun(
              'GentleVanguard diseña y construye apps a medida y sistemas empresariales para pymes y empresas que necesitan ordenar procesos, automatizar operaciones y crecer con software confiable. Trabajamos por proyecto, con contratación independiente, desde San Juan, Argentina.'
            ),
          ],
        }),
        new Paragraph({ text: 'El equipo', heading: HeadingLevel.HEADING_2 }),
        new Paragraph({
          children: [
            new TextRun({
              text: 'Emmanuel Ortiz Gutierrez',
              bold: true,
              font: FONTS.display,
            }),
            new TextRun(' — Arquitecto de Software, Ingeniero en Integración de IA, Fundador. '),
            new TextRun(
              'Más de 15 años construyendo y analizando sistemas para empresas: arquitectura de software e integración de IA en DIRECTV Latin America, consultoría técnica en GlobalLogic y Oracle, y análisis, QA y coordinación de equipos de desarrollo. Licenciado en Sistemas de Información (UNSJ).'
            ),
          ],
        }),
        new Paragraph({
          style: 'CAPTION',
          children: [
            new TextRun(
              'Estudio independiente con una persona al frente: la misma que escucha, diseña, construye y entrega cada proyecto. No hay testimonios ni certificaciones de empresa publicados, y no se inventan.'
            ),
          ],
        }),
        new Paragraph({ text: 'Líneas de servicio', heading: HeadingLevel.HEADING_2 }),
        table(
          ['Línea', 'Qué resuelve', 'Alcance típico'],
          [
            [
              'Software a medida',
              'La operación ya no entra en una planilla ni en una herramienta genérica',
              'Aplicaciones, portales, gestión de clientes, operación y seguimiento; evolución de sistemas existentes',
            ],
            [
              'Automatización',
              'Tareas repetidas y datos dispersos entre herramientas',
              'Integraciones entre sistemas, CRM y pagos; flujos de atención conversacional; tableros y reportes',
            ],
            [
              'IA aplicada',
              'Consulta y asistencia sobre información propia',
              'Asistentes conectados a la información de la organización, con límites y revisión humana definidos',
            ],
            [
              'Soporte y evolución',
              'El sistema ya existe y hay que sostenerlo',
              'Mantenimiento, mejoras, monitoreo, respaldos y nuevas integraciones',
            ],
          ]
        ),
        new Paragraph({ text: 'Cómo trabajamos', heading: HeadingLevel.HEADING_2 }),
        new Paragraph({
          children: [
            new TextRun({ text: '1. Entender el proceso. ', bold: true }),
            new TextRun('Conversamos sobre el problema, las personas involucradas y las herramientas que ya usan.'),
            new TextRun({ text: '  2. Definir el camino. ', bold: true }),
            new TextRun('Acordamos prioridades, etapas, entregables y criterios de aceptación antes de avanzar.'),
            new TextRun({ text: '  3. Construir y validar. ', bold: true }),
            new TextRun('Desarrollamos una primera versión útil, la probamos y revisamos con evidencia.'),
            new TextRun({ text: '  4. Implementar y acompañar. ', bold: true }),
            new TextRun('Preparamos la puesta en marcha, la documentación y la adopción.'),
          ],
        }),
        new Paragraph({
          style: 'CAPTION',
          children: [
            new TextRun(
              'Modelo comercial vigente: precio fijo cerrado por hito, hitos 50/40/10, pagos 100% adelantados, garantía de 30 días por producto, soporte posterior por retainer, USD netos de impuestos y validez de 30 días. Un cambio de alcance a mitad de proyecto se cotiza como addendum, nunca se absorbe en el precio fijo.'
            ),
          ],
        }),

        /* ---------------- 2. Stack ---------------- */
        new Paragraph({ children: [new PageBreak()] }),
        new Paragraph({ text: '2. Qué es el stack', heading: HeadingLevel.HEADING_1 }),
        new Paragraph({
          style: 'LEAD',
          children: [
            new TextRun(
              'Una capa de orquestación local-first para trabajar mejor con asistentes de IA. Es lo que sostiene los tiempos, la calidad y la trazabilidad de cada proyecto que el estudio entrega.'
            ),
          ],
        }),
        new Paragraph({ text: 'Las nueve capas', heading: HeadingLevel.HEADING_2 }),
        table(
          ['Capa', 'Responsabilidad'],
          [
            ['Superficies', 'Diez perfiles de herramienta auditados sobre el mismo workspace'],
            ['Orquestación', 'Enrutamiento de modelo y agente, escalado de pasos y tabla de ruteo aprendible'],
            ['Agentes', '20 definiciones con permisos y límites de pasos; 29 roles mapeados'],
            ['Capacidades', '266 skills indexadas; 29 críticas con contrato verificado'],
            ['Conocimiento', 'Engram (memoria), CodeGraph (índice), graphify (grafo AST) y Nexus (45 tablas, 24 migraciones)'],
            ['Herramientas', 'Diez servidores MCP con acceso uniforme'],
            ['Infraestructura', 'Watchtower con 36 componentes vigilados, seis modos y autoheal'],
            ['Observabilidad', 'Dashboard con trazas reales, health API de 7 componentes y exportación OTLP'],
            ['Aplicaciones', '29 apps propias que operan sobre el stack y validan la arquitectura'],
          ]
        ),
        new Paragraph({ text: 'Agentes y roles', heading: HeadingLevel.HEADING_2 }),
        new Paragraph({
          children: [
            new TextRun(
              'El roster cubre orquestación (orchestrator, session-agent, knowledge-agent, self-diag-agent), el ciclo SDD (sdd-explore, sdd-design, sdd-apply, sdd-verify), operación (ops-agent, maintenance-agent, gitflow-agent, premortem-agent, doc-agent) y áreas de negocio (mkt, sales, finance, hr, legal, bus-tele, sia). Cada agente declara modelo, permisos, límite de pasos, presupuesto y respaldo. El router elige agente y modelo por dominio, complejidad, costo y latencia.'
            ),
          ],
        }),
        new Paragraph({ text: 'Capacidades', heading: HeadingLevel.HEADING_2 }),
        new Paragraph({
          children: [
            new TextRun(
              'Las skills se invocan por contexto, no por código: el router puntúa la tarea contra la descripción de cada capacidad y propone la más cercana. Los contratos críticos se prueban en ejecución real y Nexus separa outcomes de producción, evaluación y mantenimiento. Solo 29 skills críticas se propagan a superficies externas, para no degradar la metadata del host.'
            ),
          ],
        }),
        new Paragraph({ text: 'Qué optimizamos', heading: HeadingLevel.HEADING_2 }),
        table(
          ['Dimensión', 'Cómo lo resolvemos'],
          [
            [
              'Costo de tokens',
              'Presupuestos por día, sesión y agente; enrutamiento por costo; niveles cheap, balanced y premium; failover encadenado',
            ],
            [
              'Calidad',
              '80 quality gates (75 aplicados de forma estricta) en pre-commit, commit-msg, post-commit, pre-push, CI, runtime y despliegue',
            ],
            [
              'Latencia',
              'Caché de enrutamiento, escalado de pasos por complejidad y respuesta cacheada en Nexus',
            ],
            [
              'Trazabilidad',
              'Sesiones, trazas, eventos, auditoría encadenada por hash y SBOM validado',
            ],
            [
              'Seguridad',
              '80 patrones de secretos con entropía opcional, gateway MCP, políticas fail-closed y mapeo OWASP Top 10 para agentes',
            ],
            [
              'Continuidad',
              'Snapshot de archivos sin seguimiento antes de operaciones riesgosas, respaldos programados y simulacros de recuperación',
            ],
            [
              'Ruido',
              'Recuperación BM25 con fallback por palabra clave (CRAG), compresión estructural y filtro de alucinaciones por fase',
            ],
          ]
        ),

        /* ---------------- 3. Lifecycle ---------------- */
        new Paragraph({ children: [new PageBreak()] }),
        new Paragraph({ text: '3. Ciclo de vida de desarrollo', heading: HeadingLevel.HEADING_1 }),
        new Paragraph({
          style: 'LEAD',
          children: [
            new TextRun(
              'El flujo por defecto es inline-first: explorar, implementar y verificar en proporción al riesgo. SDD queda como vía opt-in para specs de varias sesiones.'
            ),
          ],
        }),
        table(
          ['Etapa', 'Qué ocurre'],
          [
            [
              'Arranque de sesión',
              'Autostart idempotente: sesión, engram, orquestador de seguridad, codegraph, presupuestos, watchtower, dashboard y Nexus',
            ],
            [
              'Pre-proceso',
              'Inyecta contexto, skills y reglas antes de que el modelo vea el pedido',
            ],
            [
              'Alcance',
              'Chico o estándar: inline. Grande o de riesgo alto: feature-doc antes del primer write',
            ],
            [
              'Implementación',
              'Slices de unas 400 líneas y un commit convencional por slice',
            ],
            [
              'Revisión',
              'Tras una revisión aceptada, la siguiente arranca desde el delta, no desde el rango completo',
            ],
            [
              'Verificación',
              'Gates, tests, escaneo de secretos y evidencia de calidad antes de declarar terminado',
            ],
            ['Cierre', 'Reporte, acta de entrega y, cuando aplica, addendum de alcance'],
          ]
        ),
        new Paragraph({ text: 'Validaciones', heading: HeadingLevel.HEADING_2 }),
        new Paragraph({
          children: [
            new TextRun(
              'La calidad no se pide: se ejecuta. 26 gates en pre-commit, 2 en commit-msg, 2 en post-commit, 32 en pre-push, 8 en CI, 1 de gobernanza y 1 de despliegue; 71 de los 76 se aplican de forma estricta. 696 archivos de test. 36 componentes vigilados con autoheal. 23 workflows de GitHub Actions. Secret scanning con 80 patrones y entropía opcional. Auditoría con cadena prevHash + SHA-256 por evento. SBOM generado y validado.'
            ),
          ],
        }),

        /* ---------------- 4. Local first ---------------- */
        new Paragraph({ text: '4. Local primero, nube después', heading: HeadingLevel.HEADING_1 }),
        new Paragraph({
          style: 'LEAD',
          children: [
            new TextRun(
              'La operación es local y la exposición es opcional y reversible. El control del proceso no depende de un servicio externo.'
            ),
          ],
        }),
        table(
          ['Capa', 'Residencia'],
          [
            ['Orquestación y agentes', 'Local, en la máquina del equipo'],
            ['Base operacional (Nexus)', 'SQLite local en WAL, con respaldo diario programado'],
            ['Memoria y conocimiento', 'Local, con sincronización opcional'],
            ['Modelos', 'Proveedor o local, con cadena de failover'],
            ['Aplicaciones', 'Local o nube según el caso, expuestas por URL cuando hace falta'],
            ['Auditoría y trazas', 'Archivos locales versionados, archivables o enviables a un SIEM'],
          ]
        ),
        new Paragraph({
          children: [
            new TextRun({ text: 'Ya existe base de nube: ', bold: true }),
            new TextRun(
              'stack dockerizado con Caddy y Authelia para promover a cloud; publicación sincronizada del sitio público y de Academy; un worker real en producción sobre Cloudflare Workers con KV para el checkout de MercadoPago hacia el CRM; tareas programadas de sincronización, autoheal, keepalive, respaldo y despacho de publicaciones.'
            ),
          ],
        }),

        /* ---------------- 5. Areas and roles ---------------- */
        new Paragraph({ children: [new PageBreak()] }),
        new Paragraph({ text: '5. Soporte a áreas y roles', heading: HeadingLevel.HEADING_1 }),
        new Paragraph({
          style: 'LEAD',
          children: [
            new TextRun(
              'El stack no es solo para ingeniería: el roster incluye roles de negocio con sus propias capacidades, permisos y presupuestos.'
            ),
          ],
        }),
        table(
          ['Área', 'Cómo la cubre el stack'],
          [
            [
              'Comercial y ventas',
              'CRM de leads, embudos, seguimiento de oportunidades, campañas y publicación multicanal',
            ],
            [
              'Operaciones',
              'Tableros de seguimiento, agenda, turnos, centro de comandos y automatización de tareas repetidas',
            ],
            [
              'Servicio al cliente',
              'Atención conversacional determinista, escalado a humano y ticketización',
            ],
            [
              'Finanzas y administración',
              'Facturación, cobros, conciliación y controles con trazabilidad',
            ],
            [
              'Legal y cumplimiento',
              'Contratos, addendums, actas, registro de aprobaciones y políticas fail-closed',
            ],
            [
              'Talento y personas',
              'Onboarding, formación y seguimiento de incorporaciones',
            ],
            [
              'Conocimiento',
              'Biblioteca operativa, memoria persistente, grafo de conocimiento y búsqueda con gradiente',
            ],
            [
              'Comunicación',
              'Publicación automática multicanal y generación de contenido con permisos',
            ],
          ]
        ),
        new Paragraph({ text: 'Formación con GV Academy', heading: HeadingLevel.HEADING_2 }),
        new Paragraph({
          children: [
            new TextRun(
              'Catálogo publicado y en funcionamiento: 30 cursos con 442 horas de video, 33 ebooks con 371 capítulos (18 premium), 26 toolkits y 89 productos en total. Distribuidos en IA aplicada, software y programación, negocios y productividad, infraestructura, redes y ciberseguridad, y creatividad, contenido y diseño.'
            ),
          ],
        }),

        /* ---------------- 6. Experience ---------------- */
        new Paragraph({ text: '6. Qué hemos realizado', heading: HeadingLevel.HEADING_1 }),
        new Paragraph({
          style: 'LEAD',
          children: [
            new TextRun(
              'La evidencia real son desarrollos propios en funcionamiento. No son casos de clientes ni productos disponibles automáticamente para contratar.'
            ),
          ],
        }),
        table(
          ['Desarrollo propio', 'Qué resuelve'],
          [
            ['GV Academy', 'Plataforma de estudio, portal, CRM y catálogo de 89 productos'],
            ['Centro de comandos', 'Ciclo de vida de las aplicaciones: arranque, estado y logs'],
            ['Dashboard de observabilidad', 'Métricas, trazas, alertas y feedback sin datos simulados'],
            ['Bot de WhatsApp', 'Atención conversacional determinista con entrega en producción'],
            ['Analítica de entrega', 'Análisis de entrega vía Atlassian'],
            ['Agente de voz', 'Clonador de voz local'],
            ['Laboratorio de prompts', 'Fábrica local de prompts y asistentes'],
            ['Sandbox de demostraciones', 'Consola de demos multiaplicación con CLI y GUI'],
            ['Biblioteca operativa', 'Conocimiento portable versionado'],
          ]
        ),
        new Paragraph({
          style: 'CAPTION',
          children: [
            new TextRun(
              'El repositorio es privado y permanente. Las aplicaciones internas se commitean allí; el repositorio público cruza únicamente el sitio corporativo y Academy.'
            ),
          ],
        }),

        /* ---------------- 7. Pros and cons ---------------- */
        new Paragraph({ children: [new PageBreak()] }),
        new Paragraph({ text: '7. Ventajas y contras', heading: HeadingLevel.HEADING_1 }),
        new Paragraph({ text: 'Ventajas de usar el stack', heading: HeadingLevel.HEADING_2 }),
        ...bullets([
          'Velocidad: las capacidades reutilizadas entre proyectos no se vuelven a pagar.',
          'Calidad consistente: el mismo estándar de gates, tests y documentación en cada entrega.',
          'Trazabilidad completa: cada tarea deja sesión, traza, eventos y auditoría encadenada.',
          'Control de costo: presupuestos por rol y enrutamiento por costo, latencia y carga.',
          'Continuidad: el stack se actualiza y se migra con versionado, no se reescribe por cliente.',
          'Adopción: el equipo receptor aprende con material propio y documentación de adopción.',
          'Portable: funciona en la máquina del equipo y se expone en la nube cuando hace falta.',
        ]),
        new Paragraph({ text: 'Contras y costos que asumimos', heading: HeadingLevel.HEADING_2 }),
        ...bullets([
          'Es un stack de una persona: la capacidad no escala por contratación trivial.',
          'Curva de adopción: el stack exige seguir sus reglas (ODD, gates, commits por slice).',
          'Mantenimiento propio: cada upgrade del stack es trabajo real, no un paquete de terceros.',
          'No es multi-tenant de producto: el aislamiento es por proyecto y por configuración.',
          'Dependencia de modelos externos cuando se usan: el failover local existe, pero no cubre la misma calidad.',
          'Sin certificaciones externas de empresa ni SLA publicado: la garantía es contractual (30 días por producto).',
        ]),
        new Paragraph({
          text: 'Frente a no usar nada, o usar una herramienta suelta',
          heading: HeadingLevel.HEADING_2,
        }),
        table(
          ['Criterio', 'Sin stack', 'Herramienta suelta', 'Con GentleVanguard'],
          [
            ['Estándar de trabajo', 'Cada uno improvisa', 'Reglas de la herramienta', 'Un canon en el repositorio'],
            ['Costo de la IA', 'Invisible hasta la factura', 'Sin techo por rol', 'Presupuesto por día, sesión y agente'],
            ['Evidencia', 'No queda', 'Depende del proveedor', 'Traza, eventos y auditoría encadenada'],
            ['Conocimiento del proceso', 'Se pierde en cada chat', 'Vive en el proveedor', 'Vive en la base de la empresa'],
            ['Continuidad', 'Cada versión es un proyecto', 'Dependencia del proveedor', 'Versionado y migración controlada'],
          ]
        ),

        /* ---------------- 8. Deck usage ---------------- */
        new Paragraph({ children: [new PageBreak()] }),
        new Paragraph({ text: '8. El canon de presentaciones', heading: HeadingLevel.HEADING_1 }),
        new Paragraph({
          style: 'LEAD',
          children: [
            new TextRun(
              'Existe un toolkit oficial que produce los tres sets en PowerPoint editable, con tema, plantillas, iconos y diagramas. Se usa desde código o desde el archivo de plantilla con masters.'
            ),
          ],
        }),
        table(
          ['Set', 'Para quién', 'Contenido'],
          [
            [
              'Negocio y leads',
              'Responsables de negocio y empresas que evalúan contratar',
              '13 diapositivas: quiénes somos, qué hacemos, método, plataforma, alcance y precios, comparativo, Academy, prueba de trabajo y llamado a la acción',
            ],
            [
              'Enterprise',
              'Dirección de negocio y tecnología en empresa grande',
              '13 diapositivas: qué es el stack, nueve capas, escala, capacidades, operación, gobernanza, la decisión, topología, economía y ruta de adopción',
            ],
            [
              'Onboarding técnico',
              'Perfiles técnicos que se suman al stack',
              '14 diapositivas: mapa del repositorio, anatomía de una sesión, agentes, skills, comandos, Nexus, calidad, instalación, router, reglas y dónde buscar',
            ],
          ]
        ),
        new Paragraph({ text: 'Reglas de marca del canon', heading: HeadingLevel.HEADING_2 }),
        ...bullets([
          'Superficie híbrida: portadas y separadores oscuros; contenido claro para leer y proyectar.',
          'Portada con arte oficial: ilustración generada por IA y procesada con velo navy horneado en el píxel; el texto ocupa una columna angosta para no cruzar la zona iluminada.',
          'Fondo oscuro #0B1020 y fondo claro #f5f7fb. Acento #06B6D4, secundario #8B5CF6, oro #fbbf24 para momentos premium.',
          'Gradiente oficial de tres paradas: #6E4DEB, #7B63E8, #06B6D4.',
          'Títulos en Poppins 700, lectura en Inter, código y cifras en JetBrains Mono.',
          'En tema claro, el acento como texto usa #155e75 (6.78:1 sobre #f5f7fb); nunca el cian crudo.',
          'Wordmark e icono son los activos oficiales byte-idénticos al canon, en su variante transparente.',
          'Sin regla de acento bajo los títulos: ese es el sello de las diapositivas generadas por IA.',
          'Una idea por diapositiva, sin párrafos largos y sin más de seis puntos.',
        ]),
        new Paragraph({ text: 'Cómo editar', heading: HeadingLevel.HEADING_2 }),
        new Paragraph({
          children: [
            new TextRun(
              'Cada set se edita en su archivo de contenido (datos por diapositiva) o directamente en PowerPoint. El archivo de plantilla incluye seis masters: portada, portada con arte oficial, contenido claro, contenido oscuro, separador y cierre. Para agregar una diapositiva nueva: duplicar el master, escribir el contenido y volver a compilar. El toolkit se opera desde el stack con npm run decks:lint, decks:build, decks:template, decks:manual, decks:hero y decks:export:png|export:pdf.'
            ),
          ],
        }),

        /* ---------------- 9. Contact ---------------- */
        new Paragraph({ children: [new PageBreak()] }),
        new Paragraph({ text: '9. Contacto', heading: HeadingLevel.HEADING_1 }),
        new Paragraph({
          spacing: { after: 300 },
          children: [
            new TextRun({
              text: 'La primera consulta de diagnóstico es sin cargo.',
              font: FONTS.display,
              size: 30,
              bold: true,
              color: C.navy,
            }),
          ],
        }),
        new Paragraph({
          children: [new TextRun({ text: 'WhatsApp: ', bold: true }), new TextRun('+54 9 264 545-2221')],
        }),
        new Paragraph({
          children: [new TextRun({ text: 'Correo: ', bold: true }), new TextRun('gentlevanguard@gmail.com')],
        }),
        new Paragraph({
          children: [new TextRun({ text: 'Sitio: ', bold: true }), new TextRun('gentlevanguard.github.io')],
        }),
        new Paragraph({
          children: [
            new TextRun({ text: 'Academia: ', bold: true }),
            new TextRun('gentlevanguard.github.io/academy/'),
          ],
        }),
        new Paragraph({
          spacing: { before: 240 },
          children: [
            new TextRun({
              text: 'San Juan, Argentina. Trabajo por proyecto, con contratación independiente.',
              font: FONTS.body,
              size: 19,
              color: C.lightMuted,
            }),
          ],
        }),
        new Paragraph({
          spacing: { before: 400 },
          border: { top: { style: BorderStyle.SINGLE, size: 6, color: C.cyan, space: 8 } },
          children: [
            new TextRun({
              text: 'Este documento no contiene clientes, testimonios, resultados comerciales ni certificaciones de empresa: no existen y no se inventan. Las cifras citadas son verificables en el repositorio del stack.',
              font: FONTS.body,
              size: 17,
              color: C.lightMuted,
              italics: true,
            }),
          ],
        }),
      ],
    },
  ],
});

function coverBand() {
  const noBorder = { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' };
  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    borders: {
      top: noBorder,
      left: noBorder,
      right: noBorder,
      bottom: { style: BorderStyle.SINGLE, size: 18, color: C.cyan },
      insideHorizontal: noBorder,
      insideVertical: noBorder,
    },
    rows: [
      new TableRow({
        children: [
          new TableCell({
            shading: { type: ShadingType.CLEAR, fill: C.navy, color: 'auto' },
            margins: { top: 700, bottom: 700, left: 240, right: 240 },
            children: [
              new Paragraph({
                spacing: { after: 220 },
                children: [
                  new TextRun({
                    text: 'GENTLEVANGUARD',
                    font: FONTS.display,
                    size: 20,
                    bold: true,
                    color: C.cyan,
                    characterSpacing: 80,
                  }),
                ],
              }),
              new Paragraph({
                spacing: { after: 140 },
                children: [
                  new TextRun({
                    text: 'Manual oficial',
                    font: FONTS.display,
                    size: 58,
                    bold: true,
                    color: C.onDark,
                  }),
                ],
              }),
              new Paragraph({
                spacing: { after: 0 },
                children: [
                  new TextRun({
                    text: 'La empresa, el stack y el canon de presentaciones',
                    font: FONTS.display,
                    size: 26,
                    color: C.onDarkMuted,
                  }),
                ],
              }),
            ],
          }),
        ],
      }),
    ],
  });
}

function table(headers, rows) {
  const cell = (text, opts = {}) =>
    new TableCell({
      width: { size: opts.w ?? 33, type: WidthType.PERCENTAGE },
      shading: opts.fill ? { type: ShadingType.CLEAR, fill: opts.fill, color: 'auto' } : undefined,
      margins: { top: 90, bottom: 90, left: 120, right: 120 },
      children: [
        new Paragraph({
          spacing: { after: 0, line: 260 },
          children: [
            new TextRun({
              text,
              font: opts.font ?? FONTS.body,
              size: opts.size ?? 18,
              bold: opts.bold ?? false,
              color: opts.color ?? C.lightText,
            }),
          ],
        }),
      ],
    });

  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    borders: {
      top: { style: BorderStyle.SINGLE, size: 4, color: C.border },
      bottom: { style: BorderStyle.SINGLE, size: 4, color: C.border },
      left: { style: BorderStyle.SINGLE, size: 4, color: C.border },
      right: { style: BorderStyle.SINGLE, size: 4, color: C.border },
      insideHorizontal: { style: BorderStyle.SINGLE, size: 2, color: C.borderSoft },
      insideVertical: { style: BorderStyle.SINGLE, size: 2, color: C.borderSoft },
    },
    rows: [
      new TableRow({
        tableHeader: true,
        children: headers.map((h) => cell(h, { bold: true, color: C.navy, fill: C.headFill, size: 18 })),
      }),
      ...rows.map(
        (r) =>
          new TableRow({
            children: r.map((v, i) =>
              cell(String(v), { bold: i === 0, size: 17, color: i === 0 ? C.navy : C.lightMuted })
            ),
          })
      ),
    ],
  });
}

function bullets(items) {
  return items.map(
    (t) =>
      new Paragraph({
        bullet: { level: 0 },
        spacing: { after: 90, line: 300 },
        children: [new TextRun({ text: t, size: 20, color: C.lightText })],
      })
  );
}

const out = path.join(OUT, 'gv-manual-oficial.docx');
const buffer = await Packer.toBuffer(doc);
const { writeFile } = await import('node:fs/promises');
await writeFile(out, buffer);
console.log(`manual -> ${out} (${Math.round(buffer.length / 1024)} KB)`);

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log('sections: 9');
}
