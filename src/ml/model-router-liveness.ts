/**
 * Liveness de modelos referenciados por `config/model-router.json`.
 *
 * Por que existe (2026-11-27): segunda ocurrencia del período de un modelo
 * muerto en una config estructural (HOMOLOGACION-MULTI-TOOL §9.1: los pins del
 * canon cayeron el 21-11; aquí `defaults.model` + 28 agentBindings seguian
 * apuntando a `glm-5.3-flash-free`, deprecado upstream el 18-11, sin que
 * ningun check lo detectara). Clase de fricción
 * `modelo/registro-stale-sin-enforcement` — arreglo al nivel 2 de la escalera:
 * enforcement, no docs.
 *
 * Contrato: todo modelo OPERATIVO referenciado por el router (defaults,
 * fallback, agentBindings) debe existir en `config/model-health-registry.json`.
 * Los `examples` de `modelLevels` son documentación descriptiva: se reportan
 * como WARN informativo, no como fallo.
 */

export interface RouterLike {
  defaults?: { model?: string };
  fallback?: { model?: string };
  agentBindings?: Record<string, { model?: string } | undefined>;
  modelLevels?: Record<string, { examples?: string[] } | undefined>;
}

export interface RouterLivenessReport {
  /** Modelos operativos (defaults + fallback + agentBindings) referenciados. */
  operational: string[];
  /** Modelos de documentación (modelLevels examples). */
  examples: string[];
  /** Operativos que NO existen en el registro de salud. */
  deadOperational: string[];
  /** Examples que NO existen en el registro de salud (informativo). */
  staleExamples: string[];
  /** true si TODO modelo operativo está vivo. */
  ok: boolean;
}

function collect(refs: Set<string>, ...values: Array<string | undefined>): void {
  for (const value of values) {
    if (value && value.trim()) refs.add(value.trim());
  }
}

/** Modelos únicos referenciados por el router, separados por rol. */
export function collectRouterModelRefs(router: RouterLike): {
  operational: string[];
  examples: string[];
} {
  const operational = new Set<string>();
  collect(operational, router.defaults?.model, router.fallback?.model);
  for (const binding of Object.values(router.agentBindings ?? {})) {
    collect(operational, binding?.model);
  }
  const examples = new Set<string>();
  for (const level of Object.values(router.modelLevels ?? {})) {
    for (const example of level?.examples ?? []) {
      if (example.trim()) examples.add(example.trim());
    }
  }
  return { operational: [...operational].sort(), examples: [...examples].sort() };
}

/** Cruza los modelos referenciados contra las claves del registro de salud. */
export function findDeadRouterModels(
  router: RouterLike,
  knownModels: ReadonlySet<string>,
): RouterLivenessReport {
  const { operational, examples } = collectRouterModelRefs(router);
  const deadOperational = operational.filter((m) => !knownModels.has(m));
  const staleExamples = examples.filter((m) => !knownModels.has(m));
  return {
    operational,
    examples,
    deadOperational,
    staleExamples,
    ok: deadOperational.length === 0,
  };
}

/**
 * Claves de modelos del registro de salud (tolera envuelto o plano).
 * El registro mezcla ids `provider/model` con ids bare legítimos
 * (`gpt-5.6-luna`, `kimi-2-5`, `claude-haiku-4-5`): NO filtrar por slash —
 * el filtro inventaba muerto al substrate canon de model-preference.json.
 */
export function healthRegistryKeys(health: unknown): Set<string> {
  const models = (health as { models?: Record<string, unknown> })?.models;
  const flat = models ?? (health as Record<string, unknown>);
  return new Set(Object.keys(flat));
}

export interface FallbackLike {
  agentFallbacks?: Record<string, { primary?: string; chain?: string[] } | undefined>;
  global?: Record<string, unknown>;
}

/**
 * Modelos únicos operativos de `config/model-fallback.json` (primarios +
 * cadenas). Misma clase de fricción: la cadena muerta entera antes de llegar
 * al local si el primer eslabón está deprecado.
 */
export function collectFallbackModelRefs(fallback: FallbackLike): string[] {
  const refs = new Set<string>();
  for (const agent of Object.values(fallback.agentFallbacks ?? {})) {
    if (agent?.primary?.trim()) refs.add(agent.primary.trim());
    for (const model of agent?.chain ?? []) {
      if (model.trim()) refs.add(model.trim());
    }
  }
  return [...refs].sort();
}

export function findDeadFallbackModels(
  fallback: FallbackLike,
  knownModels: ReadonlySet<string>,
): { referenced: string[]; dead: string[]; ok: boolean } {
  const referenced = collectFallbackModelRefs(fallback);
  const dead = referenced.filter((m) => !knownModels.has(m));
  return { referenced, dead, ok: dead.length === 0 };
}
