import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';

// Only adapt known references. A new broken link must remain visible to the reviewer.
const references: Record<string, string[]> = {
  'docs/architecture/README.md': [
    'public-web-release-gate.md',
    '../status/PRESENCIA-PUBLICA-Y-DISENO.md',
    'visual-homologation-plan.md',
    '../design/07-motion-ux-standard.md',
    'layer-topology.md',
    'role-workflows.md',
    'architecture-standards.md',
    '../reference/SDD-GOVERNANCE-POLICY.md',
    'MCP-REGISTRY.md',
    'MODEL-IDS-CANONICOS.md',
    'MULTI-TOOL-SHARED-VS-ENCAPSULATED.md',
    'STACK-GOVERNANCE-MATRIX.md',
    'STACK-HYGIENE-POLICY.md',
    'ai-reliability-and-performance.md',
    'asset-format-policy.md',
    'codex-engram-runtime-binding.md',
    'public-web-presence.md',
    'replicated-apps-policy.md',
    'skills-governance-and-conflict-policy.md',
    'stack-latency-operating-model.md',
    'universal-quality-gate.md',
    'stack-assessment-2026-10.md',
    'adr-0022-orchestrator-loop-guard.md',
    'adr-0023-guardrails-defense-in-depth.md',
  ],
  'docs/brand/DESIGN-DECISIONS-LOG.md': ['../design/10-native-homologation-2026-10-18.md'],
  'docs/brand/README.md': [
    '../status/PRESENCIA-PUBLICA-Y-DISENO.md',
    '../design/07-motion-ux-standard.md',
  ],
  'docs/brand/UI-STANDARD-ECOSYSTEM.md': ['../design/07-motion-ux-standard.md'],
  'docs/getting-started/DEVELOPER-SETUP.md': ['../../skills/INDEX.md'],
  'docs/guides/AI-CONFIGURATION.md': ['../features/GB-2026-12-14-operabilidad-stack.md'],
  'docs/guides/ARTIFACT-RETENTION.md': [
    '../../config/artifacts-retention.json',
    '../../config/runtime-retention.json',
  ],
  'docs/guides/AUDIT-WORKFLOW.md': [
    '../../skills/gentle-vanguard-audit-skill/SKILL.md',
    '../../skills/judgment-day/SKILL.md',
  ],
  'docs/guides/instaladores-windows.md': [
    '../features/GB-20261229-instaladores-windows.md',
    '../SIGNPATH-READINESS.md',
    '../../apps/gv-deck/source/personal/HOST.md',
    '../features/GB-20261229-deck-publicacion.md',
  ],
  'docs/guides/MULTI-TOOL-USAGE.md': [
    '../architecture/MULTI-TOOL-SHARED-VS-ENCAPSULATED.md',
    '../../rules/HOMOLOGACION-MULTI-TOOL.md',
  ],
  'docs/guides/README.md': [
    '../architecture/ARCHITECTURE.md',
    '../../skills/documentation-governance/references/documentation-standards.md',
  ],
  'docs/guides/SCRIPT-LIFECYCLE.md': [
    '../../rules/NORMATIVA-SCRIPT-LIFECYCLE.md',
    '../../rules/TYPESCRIPT-FIRST-POLICY.md',
    '../operations/PS1-LEGACY-POLICY.md',
  ],
  'docs/guides/TECHNICAL-ONBOARDING.md': ['../../skills/INDEX.md'],
  'docs/guides/TESTING-STRATEGY.md': ['../../skills/testing-skill/SKILL.md'],
  'docs/marketing/README.md': [
    '../status/PRESENCIA-PUBLICA-Y-DISENO.md',
    '../presentations/public-presence.html',
    '../../.agents/product-marketing.md',
    '../operations/CONTENT-OPERATIONS-ENGINE.md',
    '../design/07-motion-ux-standard.md',
  ],
  'docs/presentations/README.md': [
    '../../GETTING-STARTED.md',
    '../OPERATIONS.md',
    '../GOVERNANCE-USERS.md',
    'public-presence.html',
    '../status/PRESENCIA-PUBLICA-Y-DISENO.md',
    '../design/07-motion-ux-standard.md',
  ],
  'docs/presentations/STACK-FACTS-BRIEF.md': [
    '../generated/stack-facts.json',
    '../generated/STACK-FACTS.md',
  ],
  'docs/reference/PLUGIN-ARCHITECTURE.md': ['../product/PLUGIN-SYSTEM.md'],
  'docs/reference/SUBAGENT-ARCHITECTURE.md': ['../../skills/multi-agent-registry/SKILL.md'],
  'docs/technical/STACK-DOCUMENTATION.md': [
    '../../ARCHITECTURE.md',
    '../generated/STACK-FACTS.md',
    '../OPERATIONS.md',
    '../operations/REFERENCIAS-DE-APPS.md',
  ],
  'docs/presentations/decks/README.md': [
    '../../../skills/gv-presentations/references/editorial.md',
  ],
};

function startGuide(root: string): string {
  const { version, engines, packageManager } = JSON.parse(
    readFileSync(join(root, 'package.json'), 'utf8'),
  );
  return `# Primeros pasos con GentleVanguard ${version}

Desde la raíz de una copia limpia, comprobá Git, Node.js ${engines.node} y ${packageManager}.
Consultá el [manifiesto](../../package.json) antes de usar instrucciones de otra versión.

\`\`\`sh
git --version
node --version
pnpm --version
pnpm install --frozen-lockfile
node --import tsx src/tools/validate-docs-links.ts
node --import tsx src/tools/check-distribution-guides.ts
\`\`\`

Para configurar el equipo, revisá la [privacidad de la instalación](../guides/installer-privacy.md)
y seguí el [inicio desde fuentes](../../README.md). El asistente puede modificar la configuración local.

## Trabajo diario

Los cinco clientes admitidos son OpenCode, Codex, GitHub Copilot, Antigravity y MiniMax.
Con ODD, resolvé un cambio acotado en la sesión y comprobá su resultado. Reservá SDD para
especificaciones profundas o cuando se solicite. Escribí los scripts nuevos en TypeScript.
Los lanzadores de inicio y parada de aplicaciones pueden usar Bash. Los ejemplos antiguos de
PowerShell y las listas previas de clientes son referencias históricas.

El presupuesto depende del modelo y del cliente. Reservá espacio para la respuesta y las
herramientas. Si el contexto supera el 80 %, registrá los pendientes y compactá cuando el cliente
lo permita. Las cifras de ejemplos y presentaciones corresponden a su fecha.

## Distribución

La [publicación manual](../REPOSITORY-PUBLICATION.md) requiere revisión y autorización del
responsable. Instalar o validar esta copia no publica cambios. Las referencias internas señaladas
en las guías quedan fuera de la distribución.
`;
}

/** Render only in the staged product, after all prerequisites have been copied. */
export function renderDistributionGuides(root: string): void {
  const start = join(root, 'docs/getting-started/README.md');
  const guide = startGuide(root);
  const pages = new Map<string, string>([[start, guide]]);
  for (const [name, urls] of Object.entries(references)) {
    const file = join(root, name);
    const body = readFileSync(file, 'utf8')
      .split(/(\x60\x60\x60[\s\S]*?\x60\x60\x60)/g)
      .map((part, i) =>
        i % 2
          ? part
          : part.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (link, label, url) =>
              urls.includes(url) && !existsSync(resolve(dirname(file), url))
                ? label + ' (referencia interna)'
                : link,
            ),
      )
      .join('');
    pages.set(
      file,
      name === 'docs/technical/STACK-DOCUMENTATION.md'
        ? body
            .replace(
              'OpenCode, Codex, Antigravity, Copilot, ZCode, MiniMax, Kimi, Qoder',
              'OpenCode, Codex, GitHub Copilot, Antigravity y MiniMax',
            )
            .replace(
              /- \*\*Skills \(263 canónicas,[^\n]*\r?\n  triggers [^\n]*\r?\n  externas con `src\/integrations\/zcode-sync.ts`\./,
              '- **Skills:** la cantidad depende de la versión y del cliente. Las fichas internas quedan fuera de esta distribución.',
            )
        : body,
    );
  }
  for (const [file, body] of pages) {
    const url = relative(dirname(file), start).split(sep).join('/');
    const note =
      '> [Guía vigente de instalación y uso](' +
      url +
      '). Las rutas, cifras y herramientas de versiones anteriores se conservan como referencia histórica.\n\n';
    writeFileSync(file, file === start || body.startsWith(note) ? body : note + body);
  }
}
