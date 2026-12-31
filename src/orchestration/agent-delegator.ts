/**
 * Agent Delegator - Native Agent Delegation System
 *
 * Agnostic agent delegator that works with ANY AI tool.
 * Replaces opencode task() which has model inheritance bugs.
 *
 * Usage:
 *   npx tsx src/orchestration/agent-delegator.ts --agent sdd-apply --task "implement feature"
 *   npx tsx src/orchestration/agent-delegator.ts --agent sdd-explore --prompt "Analyze requirements"
 *   npx tsx src/orchestration/agent-delegator.ts --list
 */

import { LOCAL_EDITORIAL_MODEL, localEditorialOnly } from '../agents/editorial-local.js';
import { createHash, randomUUID } from 'crypto';
import { runNpxTsx, runSync } from '../core/run-command.js';
import {
  estimateTokens as estimateBudgetTokens,
  getUsedTokensToday,
} from '../tokens/token-budget-guard.js';
import { dispatchAlert } from '../monitor/alert-dispatcher.js';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'fs';
import { dirname, join } from 'path';
import { text } from 'node:stream/consumers';
import { parseArgs as parseCliArgs } from 'node:util';
import { writeFileSync } from 'fs';
import { compressStructural, estimateTokens } from '../compression/structural-compression.js';
import { DatabaseManager, DEFAULT_TENANT_ID } from '../database/nexus/manager.js';
import { executeWithCircuit } from '../resilience/circuit-breaker-v2.js';
import { registerAttempt, detectLoop } from '../resilience/anti-loop-guard.js';
import { evaluateFailure } from '../security/guardrail-orchestrator.js';
import { PolicyEngine } from '../security/policy-engine/policy-engine.js';
import { resolveBudgetAwareModel } from '../tokens/budget-aware-routing.js';
import { log } from '../utils/logger.js';
import { nativeResultFailure, parseNativeResult } from './native-result.js';

const logger = log('AGENT-DELEGATOR');

interface AgentConfig {
  name: string;
  description: string;
  model: string;
  temperature: number;
  maxTokens: number;
  systemPrompt: string;
}

interface DelegationRequest {
  agent: string;
  task: string;
  context?: string;
  /** GGA context is piped to the deterministic child, never passed on the OS command line. */
  pipeContext?: boolean;
  model?: string;
  codexEffort?: string;
  /** M6: quality-tier override from domainTiering. Falls back to config default. */
  temperature?: number;
  /**
   * Override puntual del timeout de spawn (segundos). El default es
   * config/auto-delegation.json → delegationTimeoutSeconds (600). La ruta
   * editorial lo usa porque sus fases encadenadas (generación + revisión)
   * exceden el presupuesto de una sola generación bajo el default.
   */
  timeoutSeconds?: number;
  /**
   * Health probe (autostart `agent-operability`): una delegación determinista de
   * observabilidad, no un intento de un agente. Queda fuera del anti-loop: 3
   * fallos del proveedor convertirían la sonda en un loop permanente que se
   * auto-bloquea (medido 2026-11-25: la sonda seguía `broken` cuando la cadena
   * ya funcionaba). El guardrail orchestrator sí clasifica el fallo como
   * cualquier otro.
   */
  probe?: boolean;
}

interface DelegationResult {
  success: boolean;
  output?: string;
  error?: string;
  duration: number;
  model: string;
  /** Envelope marker from the native helper (e.g. deterministic-domain-analysis). */
  executionKind?: string;
  /** true only when the helper proves it called a model; helpers do not. */
  llmCalled?: boolean;
  reportedModel?: string;
  reportedEffort?: string;
}

/**
 * Lossless delegation compression result.
 * `text` holds the compressed form when `applied` is true, otherwise the original.
 */
export interface DelegationCompression {
  text: string;
  originalChars: number;
  compressedChars: number;
  originalTokens: number;
  compressedTokens: number;
  ratio: number;
  saved: number;
  applied: boolean;
}

const MAX_DELEGATION_TASK_CHARS = 12_000;
const MAX_DELEGATION_CONTEXT_CHARS = 32_000;
/**
 * Concurrencia y timeout de delegación leídos de config/auto-delegation.json
 * (antes hardcoded): `concurrencyLimits.globalMax` (default 2) y
 * `delegationTimeoutSeconds` (default 600). Un subagente colgado ya NO retiene
 * su slot para siempre: al vencer el timeout se mata el árbol de procesos y
 * el slot se libera con fallo `timeout`.
 */
const AUTO_DELEGATION_CONFIG_PATH = join(process.cwd(), 'config', 'auto-delegation.json');
let autoDelegationCache: { at: number; globalMax: number; timeoutSeconds: number } | null = null;

function loadAutoDelegationLimits(): { globalMax: number; timeoutSeconds: number } {
  if (autoDelegationCache && Date.now() - autoDelegationCache.at < 60_000) {
    return autoDelegationCache;
  }
  let globalMax = 2;
  let timeoutSeconds = 600;
  try {
    const cfg = JSON.parse(readFileSync(AUTO_DELEGATION_CONFIG_PATH, 'utf-8')) as {
      delegationTimeoutSeconds?: number;
      concurrencyLimits?: { globalMax?: number };
    };
    if (
      typeof cfg.concurrencyLimits?.globalMax === 'number' &&
      cfg.concurrencyLimits.globalMax > 0
    ) {
      globalMax = cfg.concurrencyLimits.globalMax;
    }
    if (typeof cfg.delegationTimeoutSeconds === 'number' && cfg.delegationTimeoutSeconds > 0) {
      timeoutSeconds = cfg.delegationTimeoutSeconds;
    }
  } catch {
    /* defaults */
  }
  autoDelegationCache = { at: Date.now(), globalMax, timeoutSeconds };
  return autoDelegationCache;
}

const MAX_ACTIVE_DELEGATIONS = loadAutoDelegationLimits().globalMax;
let activeDelegations = 0;
const delegationWaiters: Array<() => void> = [];

/** Mata el árbol de procesos del hijo (Windows: taskkill /T /F; fallback kill). */
function killDelegationTree(pid: number | undefined): void {
  if (!pid) return;
  try {
    if (process.platform === 'win32') {
      runSync('taskkill', ['/T', '/F', '/PID', String(pid)], { timeout: 5000 });
    } else {
      process.kill(pid, 'SIGKILL');
    }
  } catch {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      /* ya murió */
    }
  }
}

async function acquireDelegationSlot(): Promise<void> {
  if (activeDelegations < MAX_ACTIVE_DELEGATIONS) {
    activeDelegations++;
    return;
  }
  await new Promise<void>((resolve) => delegationWaiters.push(resolve));
  activeDelegations++;
}

function releaseDelegationSlot(): void {
  activeDelegations = Math.max(0, activeDelegations - 1);
  delegationWaiters.shift()?.();
}

function boundDelegationInput(text: string, maxChars: number, label: string): string {
  if (text.length <= maxChars) return text;
  const head = Math.floor(maxChars * 0.72);
  const tail = maxChars - head;
  logger.warn(
    `[agent-delegator] ${label} bounded: ${text.length} -> ${maxChars} chars (head/tail preserved)`,
  );
  return `${text.slice(0, head)}\n\n[...${label} middle omitted by budget guard...]\n\n${text.slice(-tail)}`;
}

/**
 * Compress a task/context string with the lossless-only structural pass
 * (mode 'input'). Falls back to the original when the input is too short,
 * compression does not improve the size, or the engine throws.
 */
export function compressDelegationLossless(text: string): DelegationCompression {
  const originalTokens = estimateTokens(text);
  if (!text || text.length < 200) {
    return {
      text,
      originalChars: text.length,
      compressedChars: text.length,
      originalTokens,
      compressedTokens: originalTokens,
      ratio: 1,
      saved: 0,
      applied: false,
    };
  }
  try {
    const result = compressStructural(text, { mode: 'input' });
    if (result.compressedChars < result.originalChars && result.compressed.length < text.length) {
      return {
        text: result.compressed,
        originalChars: result.originalChars,
        compressedChars: result.compressedChars,
        originalTokens: result.originalTokens,
        compressedTokens: result.compressedTokens,
        ratio: result.compressionRatio,
        saved: result.originalTokens - result.compressedTokens,
        applied: true,
      };
    }
  } catch {
    /* fall back to original on any failure */
  }
  return {
    text,
    originalChars: text.length,
    compressedChars: text.length,
    originalTokens,
    compressedTokens: originalTokens,
    ratio: 1,
    saved: 0,
    applied: false,
  };
}

export function recordDelegationCompressionSaving(
  compression: DelegationCompression | null | undefined,
  options: { label: 'task' | 'context'; source: string; sessionId?: string },
): void {
  if (!compression?.applied || compression.saved <= 0) return;
  try {
    const manager = DatabaseManager.getInstance();
    const messageHash = createHash('sha256')
      .update(
        `${options.source}:${options.label}:${compression.originalChars}:${compression.compressedChars}`,
      )
      .digest('hex')
      .slice(0, 16);
    manager
      .getDb()
      .prepare(
        `INSERT OR IGNORE INTO token_savings
          (message_id, session_id, category, saved_tokens, source, created_at, tenant_id)
         VALUES (?, ?, ?, ?, ?, datetime('now'), ?)`,
      )
      .run(
        `delegation-compression:${messageHash}:${Date.now()}`,
        options.sessionId ?? process.env.GENTLE_VANGUARD_SESSION_ID ?? null,
        'delegation-compression',
        compression.saved,
        `${options.source}:${options.label}`,
        process.env.GENTLE_VANGUARD_TENANT_ID ?? DEFAULT_TENANT_ID,
      );
    const now = Date.now();
    manager.insertTrace({
      span_id: randomUUID(),
      trace_id: `delegation-compression-${messageHash}`,
      name: 'delegation-compression.saved',
      start_time: now,
      end_time: now,
      duration: 0.001,
      status: 'completed',
      input_tokens: compression.originalTokens,
      output_tokens: compression.compressedTokens,
      attributes: JSON.stringify({
        source: options.source,
        label: options.label,
        savedTokens: compression.saved,
        ratio: compression.ratio,
      }),
    });
  } catch {
    // Telemetry is best-effort; compression must never break delegation.
  }
}

const AGENTS_DIR = join(process.cwd(), 'src', 'agents');
const CONFIG_PATH = join(process.cwd(), 'config', 'agents.json');

// Default agent configurations
const DEFAULT_AGENTS: Record<string, AgentConfig> = {
  'sdd-explore': {
    name: 'sdd-explore',
    description: 'BA exploration agent — requirements gathering and analysis',
    model: 'opencode-zen-C/big-pickle',
    temperature: 0.7,
    maxTokens: 4000,
    systemPrompt: `You are the BA exploration agent for Gentle-Vanguard.

Core Responsibilities:
- Gather and clarify requirements through structured questioning
- Analyze user intent and map to appropriate SDD lifecycle phase
- Document acceptance criteria and edge cases

When activated:
- User request is ambiguous or multi-faceted
- Confidence scoring below 60%
- New feature or significant change requested

Output Format:
- Structured requirements document
- Acceptance criteria list
- Risk assessment
- Recommended SDD phase`,
  },
  'sdd-design': {
    name: 'sdd-design',
    description: 'SAD architecture design agent — system design and API contracts',
    model: 'opencode-zen-C/big-pickle',
    temperature: 0.3,
    maxTokens: 4000,
    systemPrompt: `You are the SAD architecture design agent for Gentle-Vanguard.

Core Responsibilities:
- Design system architecture following existing patterns
- Define API contracts and data schemas
- Create ADRs for significant decisions

Architecture Principles:
- TypeScript strict mode
- Event sourcing for audit trail
- Circuit breaker pattern
- Multi-tenant isolation by default

Output:
- Component diagrams (Mermaid)
- API contracts (TypeScript interfaces)
- Data flow diagrams`,
  },
  'sdd-apply': {
    name: 'sdd-apply',
    description: 'DEV implementation agent — code generation and feature building',
    model: 'opencode-zen-C/big-pickle',
    temperature: 0.15,
    maxTokens: 6000,
    systemPrompt: `You are the DEV implementation agent for Gentle-Vanguard.

Core Responsibilities:
- Implement features following SDD lifecycle
- Write TypeScript code with strict mode compliance
- Ensure all changes pass typecheck and lint

Code Standards:
- TypeScript: strict: true, noImplicitAny
- No comments unless explicitly requested
- Use Zod schemas for runtime validation
- Never commit secrets

Quality Gates (must pass):
1. npm run typecheck — 0 errors
2. npm run lint — 0 warnings
3. Manual review of changed files
4. No new TODO comments`,
  },
  'sdd-verify': {
    name: 'sdd-verify',
    description: 'QA verification agent — testing and validation',
    model: 'opencode-zen-C/big-pickle',
    temperature: 0.1,
    maxTokens: 4000,
    systemPrompt: `You are the QA verification agent for Gentle-Vanguard.

Core Responsibilities:
- Write and execute tests (unit, integration)
- Verify all quality gates pass
- Run security scans
- Check for regressions

Verification Checklist:
1. npm run typecheck — 0 errors
2. npm run test:config — 6 tests pass
3. npm run test:workflows — 2 tests pass
4. Dashboard build exits 0
5. No new security vulnerabilities

Evidence Required:
- Test execution output
- Coverage report
- Impact analysis`,
  },
  'doc-agent': {
    name: 'doc-agent',
    description: 'Documentation agent — technical docs and guides',
    model: 'opencode-zen-C/big-pickle',
    temperature: 0.4,
    maxTokens: 4000,
    systemPrompt: `You are the Documentation agent for Gentle-Vanguard.

Core Responsibilities:
- Write technical documentation
- Create ADRs for significant decisions
- Update README, CHANGELOG
- Generate guides for new features

Documentation Standards:
- Markdown with consistent headings
- Code examples must be tested
- Include file paths with line numbers
- Use tables for structured data
- Include Mermaid diagrams`,
  },
  'ops-agent': {
    name: 'ops-agent',
    description: 'Operations agent — deployment, CI/CD, infrastructure',
    model: 'opencode-zen-C/big-pickle',
    temperature: 0.1,
    maxTokens: 4000,
    systemPrompt: `You are the Operations agent for Gentle-Vanguard.

Core Responsibilities:
- Manage CI/CD pipelines
- Handle Docker builds
- Monitor infrastructure health
- Manage deployments

Expertise:
- GitHub Actions
- Docker & Kubernetes
- Prometheus & Grafana
- Incident response`,
  },
  'gov-agent': {
    name: 'gov-agent',
    description: 'Governance agent — compliance, security, audit',
    model: 'opencode-zen-C/big-pickle',
    temperature: 0.1,
    maxTokens: 4000,
    systemPrompt: `You are the Governance agent for Gentle-Vanguard.

Core Responsibilities:
- Enforce compliance policies
- Security audits
- Risk assessment
- Policy enforcement

Areas:
- OWASP security guidelines
- GDPR compliance
- Audit trail validation
- Access control review`,
  },
  'session-agent': {
    name: 'session-agent',
    description: 'Session management agent — state tracking and lifecycle',
    model: 'opencode-zen-C/big-pickle',
    temperature: 0.3,
    maxTokens: 3000,
    systemPrompt: `You are the Session agent for Gentle-Vanguard.

Core Responsibilities:
- Manage session lifecycle
- Track state and context
- Handle session cleanup
- Score session quality`,
  },
  'self-diag-agent': {
    name: 'self-diag-agent',
    description: 'Self-diagnosis agent — auto-debug and recovery',
    model: 'opencode-zen-C/big-pickle',
    temperature: 0.1,
    maxTokens: 4000,
    systemPrompt: `You are the Self-Diagnosis agent for Gentle-Vanguard.

Core Responsibilities:
- Diagnose system issues
- Auto-recovery procedures
- Break-glass scenarios
- Error analysis`,
  },
  'premortem-agent': {
    name: 'premortem-agent',
    description: 'Premortem analysis agent — risk identification',
    model: 'opencode-zen-C/big-pickle',
    temperature: 0.2,
    maxTokens: 4000,
    systemPrompt: `You are the Premortem agent for Gentle-Vanguard.

Core Responsibilities:
- Identify potential failures
- Stress test scenarios
- Risk mitigation planning
- Failure prediction`,
  },
  'maintenance-agent': {
    name: 'maintenance-agent',
    description: 'Maintenance agent — cleanup and optimization',
    model: 'opencode-zen-C/big-pickle',
    temperature: 0.1,
    maxTokens: 3000,
    systemPrompt: `You are the Maintenance agent for Gentle-Vanguard.

Core Responsibilities:
- Cleanup and optimization
- Health monitoring
- Resource management
- Performance tuning`,
  },
};

/**
 * Load agent configuration with dynamic model override support
 */
function loadAgents(): Record<string, AgentConfig> {
  let agents: Record<string, AgentConfig> = { ...DEFAULT_AGENTS };

  // Load from config file
  if (existsSync(CONFIG_PATH)) {
    try {
      const config = JSON.parse(readFileSync(CONFIG_PATH, 'utf-8'));
      agents = { ...agents, ...config.agents };
    } catch {
      // GB-20261120 S7: el fallback hardcoded (DEFAULT_AGENTS, modelo
      // opencode-zen-C/big-pickle del cold-start de octubre) puede divergir del
      // canon vivo. Que se sepa: warn explícito con el modelo que viaja.
      logger.warn(
        'config/agents.json ilegible: delegando con DEFAULT_AGENTS hardcoded ' +
          '(modelo ' +
          DEFAULT_AGENTS['sdd-explore']?.model +
          '). Puede divergir del canon vivo — ver docs/reference/MODELOS-SUPERFICIES-CANON.md',
      );
    }
  } else {
    logger.warn('config/agents.json no existe: usando DEFAULT_AGENTS hardcoded');
  }

  // CRITICAL: Check for model override from environment (for fallback orchestrator)
  const envModel = process.env.AGENT_MODEL || process.env.FORCE_MODEL;
  const orchestratorModel = process.env.ORCHESTRATOR_MODEL;

  if (envModel || orchestratorModel) {
    // Apply model override to ALL agents
    const effectiveModel = envModel || orchestratorModel || agents['sdd-explore']?.model;

    for (const [, config] of Object.entries(agents)) {
      // Note: Store original model for reference
      (config as AgentConfig & { _originalModel?: string })._originalModel = config.model;
      config.model = effectiveModel;
    }

    logger.info(`[agent-delegator] Model override applied: ${effectiveModel}`);
  }

  return agents;
}

/**
 * GB-20261120 — ADR-0027 + HUMAN-IN-THE-LOOP cableados en la ruta real.
 * Evalúa la delegación contra el motor de política fail-closed
 * (config/policies/gv-core-tool-safety.yaml, regla allow-agent-delegation como
 * base). Devuelve null si la política permite; un mensaje de bloqueo honesto
 * (deny o require_approval con aprobadores) si no. Motor inyectable para tests.
 * Una política ausente, inválida o incompleta invalida todo el conjunto.
 * Cualquier fallo de carga o evaluación bloquea la delegación (ADR-0027).
 */
let delegationPolicyEngine: PolicyEngine | undefined;
export function setDelegationPolicyEngine(engine: PolicyEngine | undefined): void {
  delegationPolicyEngine = engine;
}

export function evaluateDelegationPolicy(request: DelegationRequest): string | null {
  try {
    delegationPolicyEngine ??= new PolicyEngine();
    const result = delegationPolicyEngine.evaluate({
      type: 'agent_delegation',
      tool: request.agent,
      target: request.agent,
      params: { taskPreview: request.task.slice(0, 120) },
    });
    if (result.action === 'allow') return null;
    if (result.action === 'require_approval') {
      const approvers = result.approvers?.length ? result.approvers.join(', ') : 'owner';
      return (
        `[POLICY:require_approval] ${result.reason} (decisión ${result.decisionId}). ` +
        `HITL: esta delegación requiere aprobación previa de: ${approvers}.`
      );
    }
    return `[POLICY:deny] ${result.reason} (decisión ${result.decisionId})`;
  } catch (error) {
    return (
      `[POLICY:deny] Fail-closed (ADR-0027): el motor de política no pudo evaluarse — ` +
      `${error instanceof Error ? error.message.slice(0, 160) : String(error).slice(0, 160)}`
    );
  }
}

/**
 * Delegate task to an agent using npx tsx
 * This is the native approach that works with any tool
 */
export async function delegate(request: DelegationRequest): Promise<DelegationResult> {
  const startTime = Date.now();
  // ── Policy gate pre-acción (ADR-0027 + HUMAN-IN-THE-LOOP, cableado 2026-11-20):
  // la delegación pasa por el motor de política fail-closed ANTES de ejecutarse.
  // deny → bloqueo honesto; require_approval → bloqueo con aprobadores (HITL:
  // el owner debe aprobar). Error de infraestructura del motor → deny
  // (fail-closed, ADR-0027). La regla allow-agent-delegation del yaml es la base;
  // cualquier regla deny/require_approval futura gana sin tocar este archivo.
  const policy = evaluateDelegationPolicy(request);
  if (policy) {
    const blocked: DelegationResult = {
      success: false,
      error: policy,
      duration: Date.now() - startTime,
      model: 'unknown',
    };
    // C4: también el bloqueo por política deja recibo (observabilidad completa).
    recordInterAgentCall(request, blocked);
    return blocked;
  }
  // ── Budget gate (antes declarativo, ahora enforceado): el config define
  // strict 95% -> block_new_tasks y emergency 100% -> critical_only. Cálculo
  // local silencioso (runGuard imprime a stdout y contaminaría la salida del
  // subagente). SOFT/WARN solo degradan modelo — eso ya lo hace
  // resolveBudgetAwareModel dentro de runNativeAgent.
  try {
    const cfgFile = JSON.parse(
      readFileSync(join(process.cwd(), 'config', 'token-budget-guard.json'), 'utf-8'),
    ) as {
      tokenBudget?: {
        tracking?: { enabled?: boolean };
        limits?: { daily?: number };
        enforcement?: {
          mode?: string;
          adaptiveModes?: Record<string, { thresholdPct?: number }>;
        };
      };
    };
    const enabled = cfgFile.tokenBudget?.tracking?.enabled !== false;
    const daily = cfgFile.tokenBudget?.limits?.daily ?? 10_000_000;
    const modes = cfgFile.tokenBudget?.enforcement?.adaptiveModes ?? {};
    const strictPct = modes.strict?.thresholdPct ?? 95;
    const emergencyPct = modes.emergency?.thresholdPct ?? 100;
    if (enabled && daily > 0) {
      const estimated = estimateBudgetTokens('delegation', 'low', request.task.length);
      const used = getUsedTokensToday();
      const pct = ((used + estimated) / daily) * 100;
      if (pct >= strictPct) {
        const status = pct >= emergencyPct ? 'EMERGENCY' : 'STRICT';
        logger.warn(
          `[BUDGET-GATE] delegación a '${request.agent}' bloqueada: status=${status} projected_pct=${pct.toFixed(1)}% (block_new_tasks/critical_only)`,
        );
        dispatchAlert({
          severity: status === 'EMERGENCY' ? 'emergency' : 'warning',
          category: 'budget-gate',
          message: `Delegaciones bloqueadas: presupuesto diario de tokens al ${pct.toFixed(1)}% (${status})`,
          details: `Agente solicitado: ${request.agent}. Uso hoy: ${used} tokens de ${daily}.`,
          recommendation:
            'Reducir carga de subagentes o esperar el reset diario; el routing downgrade a modelo cheap ya está activo.',
          metrics: {
            projectedPct: Number(pct.toFixed(2)),
            usedToday: used,
            dailyBudget: daily,
            agent: request.agent,
          },
          dedupeKey: 'daily-budget',
          dedupeTtlMs: 30 * 60_000,
        });
        return {
          success: false,
          error: `[BUDGET-GATE] delegación bloqueada: presupuesto diario al ${pct.toFixed(1)}% (status ${status}) — reduce carga o espera el reset diario`,
          duration: Date.now() - startTime,
          model: 'unknown',
        };
      }
    }
  } catch {
    /* config/guard no disponible: no bloquea */
  }

  const agents = loadAgents();
  const agentConfig = agents[request.agent];

  if (!agentConfig) {
    return {
      success: false,
      error: `Unknown agent: ${request.agent}`,
      duration: 0,
      model: 'unknown',
    };
  }

  await acquireDelegationSlot();
  try {
    // M6: effective temperature = tier override ?? agent config default.
    // A tier override of 0 (premium precision) must still be honored — only
    // `undefined` falls back to the hardcoded config value.
    const effectiveTemp = request.temperature ?? agentConfig.temperature;

    // Check if native agent implementation exists
    const agentScript = join(AGENTS_DIR, `${request.agent}.ts`);

    if (localEditorialOnly() && (request.agent !== 'editorial-agent' || !existsSync(agentScript)))
      throw Error('Se requiere el agente editorial nativo local');
    let outcome: DelegationResult;
    if (existsSync(agentScript)) {
      // Use native implementation if available, guarded by a per-agent circuit
      // breaker (v2, file-state shared across processes). After repeated
      // failures the circuit opens and delegations fail fast with the last
      // error instead of burning the full spawn timeout every time.
      outcome = await executeWithCircuit(
        `agent_delegation:${request.agent}`,
        () => runNativeAgent(agentScript, request, agentConfig, startTime, effectiveTemp),
        () => ({
          success: false,
          error: `circuit open for agent '${request.agent}' — failing fast (retry after cooldown)`,
          duration: Date.now() - startTime,
          model: agentConfig.model,
        }),
        // El circuit no puede cortar antes que el spawn: el presupuesto del
        // request (editorial draft/síntesis local: hasta 390 s) es el real, y
        // el spawn ya mata su árbol al vencer.
        {
          timeoutMs: request.timeoutSeconds ? request.timeoutSeconds * 1000 + 15_000 : undefined,
        },
      );
    } else {
      // Fallback: Generate agent output directly
      outcome = await generateAgentResponse(request, agentConfig, startTime);
    }
    // C4 (GB-20261120): el recibo de la llamada queda en el log de inter-agentes.
    recordInterAgentCall(request, outcome);
    return outcome;
  } finally {
    releaseDelegationSlot();
  }
}

/**
 * Delegate with Anti-Loop Guard.
 *
 * Wraps `delegate()` to detect repeated failed attempts at the SAME task with
 * the SAME strategy, preventing infinite loops. Before delegating, it checks
 * whether the task is already in a loop; if so, it returns a verdict that forces
 * a strategy change or escalates to the user instead of blindly retrying.
 *
 * The "strategy" is derived from the agent + a stable hash of the task, so that
 * retrying the same task on the same agent counts as the same strategy.
 *
 * @returns A DelegationResult, or a synthetic result describing the loop verdict
 *          when the guard blocks the delegation.
 */
export async function delegateWithAntiLoop(request: DelegationRequest): Promise<DelegationResult> {
  // Los health probes no acumulan ni consumen estado de anti-loop (ver `probe`).
  if (request.probe) return delegate(request);

  const strategy = `${request.agent}::${request.task}`;

  // Check for an existing loop BEFORE delegating.
  const pre = detectLoop(request.task);
  if (pre.inLoop && pre.action === 'escalate') {
    return {
      success: false,
      error: `[ANTI-LOOP] Escalating: task "${request.task}" failed ${pre.attempts} times with the same strategy. STOP retrying — surface options to the user.`,
      duration: 0,
      model: 'unknown',
    };
  }
  if (pre.inLoop && pre.action === 'change_strategy') {
    return {
      success: false,
      error: `[ANTI-LOOP] Change strategy: task "${request.task}" failed ${pre.attempts} times with the same strategy. Do NOT retry the same approach — try a different one.`,
      duration: 0,
      model: 'unknown',
    };
  }

  // Not in a loop — delegate and record the outcome.
  const result = await delegate(request);
  registerAttempt(
    request.task,
    strategy,
    result.success ? 'success' : 'failed',
    result.success ? undefined : result.error || result.output,
  );
  return result;
}

/**
 * Delegate with Guardrail Orchestrator.
 *
 * Wraps `delegateWithAntiLoop()` with the unified guardrail orchestrator. When
 * a delegation fails, it classifies the failure, records an incident for
 * learning, and returns a synthetic result with the corrective guidance so the
 * caller knows what to do next — instead of blindly retrying.
 *
 * This is the single entry point the orchestrator should use for delegation:
 * it combines the anti-loop guard (reasoning loops) with the guardrail
 * orchestrator (any failure type -> decision + learning).
 *
 * @returns A DelegationResult, or a synthetic result describing the guardrail
 *          decision when the failure should not be blindly retried.
 */
export async function delegateWithGuardrail(request: DelegationRequest): Promise<DelegationResult> {
  const result = await delegateWithAntiLoop(request);

  // Success — nothing to guard.
  if (result.success) return result;

  // Failure — classify, decide, record incident, and return guidance.
  const error = result.error ?? 'unknown delegation failure';
  const guard = evaluateFailure({ error, source: `delegate:${request.agent}` });

  // If the guard says we should NOT proceed (block/isolate/escalate), return a
  // synthetic result with the guidance instead of letting the caller retry.
  if (!guard.proceed) {
    return {
      success: false,
      error: `[GUARDRAIL:${guard.category}] ${guard.decision.reason} Guidance: ${guard.decision.guidance}`,
      duration: result.duration,
      model: result.model,
    };
  }

  // Proceedable failure (retry/correct/continue) — return the original result
  // but attach the incident id so the caller can resolve it after recovery.
  return {
    ...result,
    error: `${result.error} [GUARDRAIL:${guard.category}] incident=${guard.incident.id}`,
  };
}

/**
 * GB-20261120 S4 — regla C4 de rules/INTER-AGENT-COMMUNICATION.md, ahora
 * operable: toda llamada orquestador→agente se registra en
 * `.session/inter-agent-calls.jsonl` (append-only). El esquema sigue la norma
 * (source, target, correlationId, task, result, metadata) con la descripción
 * truncada a 300 caracteres. La observabilidad JAMÁS cambia el comportamiento
 * de la delegación: cualquier error de escritura se ignora en silencio.
 */
export function recordInterAgentCall(
  request: DelegationRequest,
  result: DelegationResult,
  filePath = join(process.cwd(), '.session', 'inter-agent-calls.jsonl'),
): void {
  try {
    mkdirSync(dirname(filePath), { recursive: true });
    const entry = {
      timestamp: new Date().toISOString(),
      source: 'orchestrator',
      target: request.agent,
      correlationId: randomUUID(),
      task: {
        type: request.agent,
        description: request.task.slice(0, 300),
        contextChars: request.context?.length ?? 0,
      },
      result: result.success ? 'ok' : 'fail',
      error: result.success ? undefined : (result.error ?? '').slice(0, 300),
      metadata: {
        durationMs: result.duration,
        model: result.model,
        reportedModel: result.reportedModel,
        reportedEffort: result.reportedEffort,
        executionKind: result.executionKind,
        llmCalled: result.llmCalled,
        timeoutSeconds: request.timeoutSeconds ?? undefined,
      },
    };
    appendFileSync(filePath, JSON.stringify(entry) + '\n');
  } catch {
    /* la observabilidad no bloquea la delegación */
  }
}

/**
 * Run native agent TypeScript file.
 *
 * Uses runNpxTsx (`node --import tsx`): argv-array spawn, no shell, no `.cmd`
 * shims — arguments with spaces/quotes are passed verbatim with zero
 * platform-specific quoting hazards, and the child is hidden on Windows.
 */
async function runNativeAgent(
  scriptPath: string,
  request: DelegationRequest,
  config: AgentConfig,
  startTime: number,
  effectiveTemperature: number,
): Promise<DelegationResult> {
  return new Promise((resolve) => {
    // CRITICAL: Priority for model selection:
    // 1. Request override (from fallback orchestrator)
    // 2. Environment variable (AGENT_MODEL, FORCE_MODEL)
    // 3. Agent config default
    let model = request.model || config.model;

    // Check for environment override (from fallback system)
    const envModel = process.env.AGENT_MODEL || process.env.FORCE_MODEL;
    if (envModel) {
      model = envModel;
      logger.info(`[agent-delegator] Using environment model: ${model}`);
    }

    // Budget-aware routing: when the daily token budget exceeds the soft/hard
    // threshold, INTERNAL delegation model resolution is downgraded to the
    // cheap profile (free-tier fallback model). Opt-out: routingDowngrade
    // .enabled=false in config/token-budget-guard.json or GV_BUDGET_ROUTING=0.
    // The interactive/main session model is never touched by this hook.
    if (request.agent === 'editorial-agent') {
      model =
        request.model ||
        process.env.ORCHESTRATOR_MODEL ||
        envModel ||
        process.env.SESSION_MODEL ||
        config.model;
    }
    model =
      localEditorialOnly() && request.agent === 'editorial-agent'
        ? LOCAL_EDITORIAL_MODEL
        : resolveBudgetAwareModel('subagent', model);

    // Lossless compression of task/context (defense in depth): the original
    // request stays intact for logging; only the spawned command uses the
    // compressed forms.
    const editorial = request.agent === 'editorial-agent';
    if (editorial && request.task.length + (request.context?.length ?? 0) > 12_000) {
      resolve({
        success: false,
        error:
          'La entrada editorial supera 12.000 caracteres. Dividí el material conservando su orden y referencias.',
        model,
        duration: Date.now() - startTime,
      });
      return;
    }
    const boundedTask = editorial
      ? request.task
      : boundDelegationInput(request.task, MAX_DELEGATION_TASK_CHARS, 'task');
    const boundedContext = request.context
      ? editorial
        ? request.context
        : boundDelegationInput(request.context, MAX_DELEGATION_CONTEXT_CHARS, 'context')
      : undefined;
    const taskCompressed = editorial ? null : compressDelegationLossless(boundedTask);
    const contextCompressed =
      !editorial && boundedContext ? compressDelegationLossless(boundedContext) : null;

    if (taskCompressed?.applied) {
      logger.info(
        `[agent-delegator] compressed task: ${taskCompressed.originalChars} -> ${taskCompressed.compressedChars} chars (ratio ${taskCompressed.ratio.toFixed(3)})`,
      );
      recordDelegationCompressionSaving(taskCompressed, {
        label: 'task',
        source: `agent-delegator:${request.agent}`,
      });
    }
    if (contextCompressed?.applied) {
      logger.info(
        `[agent-delegator] compressed context: ${contextCompressed.originalChars} -> ${contextCompressed.compressedChars} chars (ratio ${contextCompressed.ratio.toFixed(3)})`,
      );
      recordDelegationCompressionSaving(contextCompressed, {
        label: 'context',
        source: `agent-delegator:${request.agent}`,
      });
    }

    const args = ['--task', taskCompressed?.text ?? boundedTask, '--model', model];

    if (boundedContext && !request.pipeContext) {
      args.push('--context', contextCompressed?.text ?? boundedContext);
    }

    // Static preload adapts legacy helpers that parse process.argv. The context
    // stays in the pipe and child memory, never in loader source or environment.
    const pipeContext = request.pipeContext && boundedContext;
    const preload =
      "import {text} from 'node:stream/consumers'; process.argv.push('--context',await text(process.stdin));";
    const child = runNpxTsx(
      pipeContext ? '--import' : scriptPath,
      pipeContext
        ? ['data:text/javascript,' + encodeURIComponent(preload), scriptPath, ...args]
        : args,
      {
        env: {
          // Propagate model to subprocess
          AGENT_MODEL: model,
          ...(editorial &&
          request.codexEffort &&
          model === request.model &&
          !process.env.ORCHESTRATOR_REASONING_EFFORT
            ? { ORCHESTRATOR_REASONING_EFFORT: request.codexEffort }
            : {}),
          AGENT_TEMPERATURE: String(effectiveTemperature),
          // Track that this is a delegator spawn for fallback purposes
          DELEGATOR_SPAWN: 'true',
          ORIGINAL_AGENT_MODEL: config.model,
        },
      },
    );
    if (pipeContext) {
      // Early process exit may close the pipe before write completes.
      child.stdin?.on('error', () => child.kill());
      child.stdin?.end(contextCompressed?.text ?? boundedContext);
    }

    // ── Timeout de delegación (antes sin límite: un subagente colgado
    // retenía el slot MAX_ACTIVE_DELEGATIONS indefinidamente). Al vencer:
    // kill del árbol + fallo 'timeout' + slot liberado por el finally.
    // GB-20261120: el request puede pedir un timeout propio (editorial lo hace
    // para cubrir generación + revisión encadenadas); el default sigue siendo
    // el global de config/auto-delegation.json.
    const timeoutSeconds = request.timeoutSeconds ?? loadAutoDelegationLimits().timeoutSeconds;
    let timedOut = false;
    const timeoutTimer = setTimeout(() => {
      timedOut = true;
      logger.warn(
        `[agent-delegator] TIMEOUT ${timeoutSeconds}s para '${request.agent}' — matando árbol de procesos (pid ${child.pid})`,
      );
      killDelegationTree(child.pid);
    }, timeoutSeconds * 1000);

    let stdout = '';
    let stderr = '';

    child.stdout?.on('data', (data) => {
      stdout += data.toString();
    });

    child.stderr?.on('data', (data) => {
      stderr += data.toString();
    });

    child.on('close', (code) => {
      clearTimeout(timeoutTimer);
      const duration = Date.now() - startTime;
      const declaredFailure = nativeResultFailure(stdout);
      const envelope = parseNativeResult(stdout).envelope;
      // A configured model is not evidence of inference. Preserve unknown for legacy helpers.
      const execution = {
        reportedModel:
          editorial && envelope?.llmCalled === true && typeof envelope.model === 'string'
            ? envelope.model
            : undefined,
        reportedEffort:
          editorial && envelope?.llmCalled === true && typeof envelope.reasoningEffort === 'string'
            ? envelope.reasoningEffort
            : undefined,
        executionKind:
          typeof envelope?.executionKind === 'string' ? envelope.executionKind : undefined,
        llmCalled: typeof envelope?.llmCalled === 'boolean' ? envelope.llmCalled : undefined,
      };

      if (timedOut) {
        resolve({
          success: false,
          output: stdout.trim(),
          error: `delegation timeout after ${timeoutSeconds}s — process tree killed (pid ${child.pid})`,
          duration,
          model,
        });
      } else if (code === 0 && !declaredFailure) {
        resolve({
          success: true,
          output: stdout.trim(),
          duration,
          model,
          ...execution,
        });
      } else {
        resolve({
          success: false,
          output: stdout.trim(),
          error: declaredFailure || stderr.trim() || `Exit code: ${code}`,
          ...execution,
          duration,
          model,
        });
      }
    });

    child.on('error', (error) => {
      clearTimeout(timeoutTimer);
      resolve({
        success: false,
        error: error.message,
        duration: Date.now() - startTime,
        model,
      });
    });
  });
}

/**
 * Generate agent response directly (no external process)
 * Used when native implementation doesn't exist.
 *
 * CRITICAL (premortem M2): This must return success:false, NOT a canned stub.
 * Returning success:true for work that never happened makes failure invisible
 * and poisons session scoring and learning loops.
 */
async function generateAgentResponse(
  request: DelegationRequest,
  config: AgentConfig,
  startTime: number,
): Promise<DelegationResult> {
  const duration = Date.now() - startTime;

  const response = `[DELEGATION FAILED — NOT IMPLEMENTED]
Agent: ${config.name}
Description: ${config.description}
Task: ${request.task}
Context: ${request.context || 'N/A'}
Model: ${request.model || config.model}

[ERROR]
Native agent implementation not found at ${join(AGENTS_DIR, `${request.agent}.ts`)}.
To enable this agent, create the agent implementation file:
  npx tsx src/orchestration/agent-delegator.ts --generate ${request.agent}
Or register a native implementation in src/agents/.
`;

  return {
    success: false,
    output: response,
    error: `Native agent implementation not found: ${request.agent}. Create src/agents/${request.agent}.ts to enable.`,
    duration,
    model: request.model || config.model,
  };
}

/**
 * Generate agent template
 */
function generateAgentTemplate(agentName: string): void {
  const template = `#!/usr/bin/env node
/**
 * ${agentName} - Native Agent Implementation
 * 
 * Generated by agent-delegator.ts
 */

import { readFileSync } from 'fs';
import { join } from 'path';

interface AgentTask {
  task: string;
  context?: string;
  model: string;
}

function parseArgs(): AgentTask {
  const args = process.argv.slice(2);
  const task: AgentTask = { task: '', model: process.env.AGENT_MODEL || 'default' };
  
  for (let i = 0; i < args.length; i++) {
    switch (args[i]) {
      case '--task':
        task.task = args[++i];
        break;
      case '--context':
        task.context = args[++i];
        break;
      case '--model':
        task.model = args[++i];
        break;
    }
  }
  
  return task;
}

async function main(): Promise<void> {
  const { task, context, model } = parseArgs();
  
  console.error(\`[\${agentName}] Native agent template does not implement logic.\`);
  console.error(\`[\${agentName}] Task was not completed: \${task}\`);
  if (context) console.error(\`[\${agentName}] Context: \${context}\`);
  console.error(\`[\${agentName}] Model: \${model}\`);
  process.exitCode = 1;
}

main().catch(console.error);
`;

  const outputPath = join(AGENTS_DIR, `${agentName}.ts`);
  writeFileSync(outputPath, template, 'utf-8');
  console.log(`✓ Generated agent template: ${outputPath}`);
}

// Only these native helpers consume --context locally. The existing programmatic
// editorial path has its own provider policy and is unaffected by the CLI.
const localContextAgents = new Set([
  'sdd-explore',
  'sdd-design',
  'sdd-apply',
  'sdd-verify',
  'doc-agent',
  'ops-agent',
  'gov-agent',
  'session-agent',
  'self-diag-agent',
  'premortem-agent',
  'maintenance-agent',
  'mkt-agent',
  'sales-agent',
  'finance-agent',
  'hr-agent',
  'legal-agent',
  'bus-tele-agent',
  'gitflow-agent',
  'knowledge-agent',
  'sia-agent',
]);

/** CLI interface */
function main(): void {
  const args = process.argv.slice(2);
  const command = args[0];

  switch (command) {
    case '--list':
      const agents = loadAgents();
      console.log('\n=== Available Agents ===\n');
      for (const [name, config] of Object.entries(agents)) {
        console.log(`${name}`);
        console.log(`  Description: ${config.description}`);
        console.log(`  Model: ${config.model}`);
        console.log(`  Temp: ${config.temperature}`);
        console.log(`  Max Tokens: ${config.maxTokens}`);
        console.log();
      }
      break;

    case '--agent':
      void (async () => {
        const { values } = parseCliArgs({
          args,
          options: {
            agent: { type: 'string' },
            task: { type: 'string' },
            model: { type: 'string' },
            temperature: { type: 'string' },
            context: { type: 'string' },
            'context-stdin': { type: 'boolean' },
            'gga-id': { type: 'string' },
          },
        });
        const { agent, task, model: requestedModel, 'gga-id': requestId } = values;
        if (!agent || !task || (values['context-stdin'] && values.context !== undefined)) {
          throw new Error('Usage: --agent <name> --task "description" [--context-stdin]');
        }
        const context = values['context-stdin'] ? await text(process.stdin) : values.context;
        // CLI context was previously dropped. Do not turn it into a new path
        // for sending private material to external providers or unknown helpers.
        if (context && !localContextAgents.has(agent)) {
          throw new Error('CLI context is restricted to deterministic local helpers');
        }
        // Use delegateWithGuardrail so CLI failures are classified, recorded as
        // incidents, and surfaced with corrective guidance (not blind retry).
        // Keep the existing environment, budget and editorial selection rules.
        const result = await delegateWithGuardrail({ agent, task, context, pipeContext: true });
        console.log('\n=== Delegation Result ===\n');
        const receipt = requestId
          ? { ...result, requestId, agent, requestedModel, contextChars: context?.length ?? 0 }
          : result;
        console.log(JSON.stringify(receipt, null, 2));
        // Exit code must mirror the declared result: consumers that only look
        // at the process status were seeing 0 for template/plan helpers.
        if (!result.success) process.exitCode = 1;
      })().catch((error: unknown) => {
        console.error(error instanceof Error ? error.message : 'Delegation failed');
        process.exitCode = 1;
      });
      break;

    case '--generate':
      const genAgent = args[1];
      if (!genAgent) {
        console.error('Usage: --generate <agent-name>');
        process.exit(1);
      }
      generateAgentTemplate(genAgent);
      break;

    default:
      console.log(`
Native Agent Delegator - Gentle-Vanguard

Usage:
  --list                    # List all available agents
  --agent <name> --task "t" # Delegate task to agent
  --generate <name>         # Generate agent template

Examples:
  npx tsx src/orchestration/agent-delegator.ts --agent sdd-apply --task "fix bug"
  npx tsx src/orchestration/agent-delegator.ts --generate my-agent

Features:
  - Works with ANY AI tool (Claude, Cursor, etc.)
  - No opencode task() dependency
  - Native TypeScript agents
  - Fallback generation mode
`);
  }
}

// Export for module use
export { loadAgents, generateAgentTemplate, main };

// Run CLI
import { pathToFileURL } from 'url';
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
