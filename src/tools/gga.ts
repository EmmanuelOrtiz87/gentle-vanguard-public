#!/usr/bin/env node
/**
 * Deprecated provider switcher retained for existing callers.
 * New tasks use src/orchestration/route-and-delegate.ts (delegate:run).
 * See docs/gga-system.md for migration constraints.
 */

import { modelStatePath } from '../ml/model-session-state.js';
import { runNpxTsx } from '../core/run-command.js';
import { nativeResultFailure, parseNativeResult } from '../orchestration/native-result.js';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'fs';
import { join } from 'path';

// =============================================================================
// TYPES
// =============================================================================

interface GGADelegationOptions {
  agent: string;
  task: string;
  /** Synthetic or shareable material only. Local helpers may echo it in their output. */
  context?: string;
  /**
   * Modelo preferido (si no se especifica, auto-detecta)
   */
  preferredModel?: string;
  /**
   * Cadena de fallback explícita (opcional)
   */
  fallbackChain?: string[];
  /**
   * Número máximo de reintentos (default: 3)
   */
  maxRetries?: number;
  /**
   * Tiempo de espera por intento (ms)
   */
  timeout?: number;
}

interface GGADelegationResult {
  success: boolean;
  output: string;
  error?: string;
  /** Compatibility alias for observedModel. 'none' when inference is unverified. */
  model: string;
  requestedModel: string | null;
  observedModel: string | null;
  llmCalled: boolean | null;
  executionKind: string | null;
  originalModel?: string;
  duration: number;
  attempts: number;
  switchOccurred: boolean;
  exhaustedProviders: string[];
}

interface ProviderHealth {
  provider: string;
  model: string;
  status: 'healthy' | 'degraded' | 'unavailable';
  lastChecked: string;
  consecutiveErrors: number;
  quotaExhausted?: boolean;
}

interface GGAState {
  version: string;
  lastUpdated: string;
  currentProvider: string;
  health: Record<string, ProviderHealth>;
  exhaustedProviders: string[];
  switchHistory: {
    timestamp: string;
    from: string;
    to: string;
    reason: string;
  }[];
}

// =============================================================================
// CONSTANTS
// =============================================================================

const ROOT = process.cwd();
const GGA_STATE_FILE = join(ROOT, '.runtime', 'gga-state.json');
const GGA_LOG_FILE = join(ROOT, '.logs', 'gga.log');
// Provider health file (reserved for future use)
// const PROVIDER_HEALTH_FILE = join(ROOT, '.runtime', 'provider-health.json');

// Default providers in order of preference (absorbed from gentle-ai pattern)
const DEFAULT_PROVIDER_CHAIN = [
  { provider: 'opencode-zen-C', model: 'big-pickle', id: 'opencode-zen-C/big-pickle' },
  {
    provider: 'opencode-zen-C',
    model: 'mimo-v2.6-flash-free',
    id: 'opencode-zen-C/mimo-v2.6-flash-free',
  },
];

// Error patterns that trigger provider switch (comprehensive list from gentle-ai)
const SWITCH_TRIGGERS = [
  // Quota/Credit errors
  { pattern: /Free usage exceeded/i, reason: 'quota_exhausted' },
  { pattern: /subscribe to go/i, reason: 'subscription_required' },
  { pattern: /quota exceeded/i, reason: 'quota_exhausted' },
  { pattern: /credits exhausted/i, reason: 'credits_exhausted' },
  { pattern: /rate limit/i, reason: 'rate_limited' },
  { pattern: /429 too many requests/i, reason: 'rate_limited' },
  { pattern: /insufficient_quota/i, reason: 'quota_exhausted' },
  { pattern: /daily limit exceeded/i, reason: 'daily_quota_exhausted' },
  { pattern: /API rate limit/i, reason: 'api_rate_limited' },

  // Model availability errors
  { pattern: /model not found/i, reason: 'model_unavailable' },
  { pattern: /provider.*not found/i, reason: 'provider_unavailable' },
  { pattern: /model unavailable/i, reason: 'model_unavailable' },
  { pattern: /unknown model/i, reason: 'model_unavailable' },

  // Auth errors
  { pattern: /authentication error/i, reason: 'auth_failed' },
  { pattern: /unauthorized/i, reason: 'auth_failed' },
  { pattern: /invalid api key/i, reason: 'auth_failed' },
  { pattern: /forbidden/i, reason: 'auth_forbidden' },

  // Connection errors
  { pattern: /api connection error/i, reason: 'connection_failed' },
  { pattern: /ECONNREFUSED/i, reason: 'connection_failed' },
  { pattern: /ENOTFOUND/i, reason: 'dns_failed' },
  { pattern: /timeout/i, reason: 'timeout' },
  { pattern: /deadline exceeded/i, reason: 'timeout' },
  { pattern: /request timed out/i, reason: 'timeout' },
  { pattern: /socket hang up/i, reason: 'socket_error' },

  // Inheritance errors
  { pattern: /inherit-from-session/i, reason: 'inheritance_failed' },
  { pattern: /INHERITED_MODEL_CONFIG/i, reason: 'config_inheritance_failed' },
];

// =============================================================================
// UTILITY FUNCTIONS
// =============================================================================

function log(level: 'info' | 'warn' | 'error' | 'debug', message: string): void {
  const timestamp = new Date().toISOString();
  const entry = `[${timestamp}] [${level.toUpperCase()}] [GGA] ${message}`;

  // Console output
  if (level === 'error') {
    console.error(entry);
  } else if (level === 'warn') {
    console.warn(entry);
  } else {
    console.log(entry);
  }

  // File logging
  try {
    const logDir = join(ROOT, '.logs');
    if (!existsSync(logDir)) mkdirSync(logDir, { recursive: true });
    writeFileSync(GGA_LOG_FILE, entry + '\n', { flag: 'a' });
  } catch {
    // Non-blocking
  }
}

function loadGGAState(): GGAState {
  try {
    if (existsSync(GGA_STATE_FILE)) {
      return JSON.parse(readFileSync(GGA_STATE_FILE, 'utf-8'));
    }
  } catch {
    log('warn', 'Could not load GGA state, using defaults');
  }

  return {
    version: '1.0.0',
    lastUpdated: new Date().toISOString(),
    currentProvider: 'opencode-zen-C/big-pickle',
    health: {},
    exhaustedProviders: [],
    switchHistory: [],
  };
}

function saveGGAState(state: GGAState): void {
  try {
    const runtimeDir = join(ROOT, '.runtime');
    if (!existsSync(runtimeDir)) mkdirSync(runtimeDir, { recursive: true });
    state.lastUpdated = new Date().toISOString();
    writeFileSync(GGA_STATE_FILE, JSON.stringify(state, null, 2));
  } catch {
    log('warn', 'Could not save GGA state');
  }
}

function checkSwitchTrigger(error: string): { shouldSwitch: boolean; reason?: string } {
  const normalizedError = error.toLowerCase();

  for (const trigger of SWITCH_TRIGGERS) {
    if (trigger.pattern.test(normalizedError)) {
      return { shouldSwitch: true, reason: trigger.reason };
    }
  }

  return { shouldSwitch: false };
}

function getDetectedModel(): string {
  // Priority 1: Environment variable
  const envModel =
    process.env.GGA_MODEL ||
    process.env.ORCHESTRATOR_MODEL ||
    process.env.AGENT_MODEL ||
    process.env.FORCE_MODEL;

  if (envModel) {
    log('debug', `Detected model from env: ${envModel}`);
    return envModel;
  }

  // Priority 2: Active model file
  const activeModelFile = modelStatePath(ROOT);
  try {
    if (existsSync(activeModelFile)) {
      const content = JSON.parse(readFileSync(activeModelFile, 'utf-8'));
      if (content.model) {
        log('debug', `Detected model from active file: ${content.model}`);
        return content.model;
      }
    }
  } catch {
    // Fall through
  }

  // Priority 3: Session context
  const sessionFile = join(ROOT, '.session', 'session-current.json');
  try {
    if (existsSync(sessionFile)) {
      const content = JSON.parse(readFileSync(sessionFile, 'utf-8'));
      if (content.model) {
        log('debug', `Detected model from session: ${content.model}`);
        return content.model;
      }
    }
  } catch {
    // Fall through
  }

  // Default
  log('debug', 'Using default model: opencode-zen-C/big-pickle');
  return 'opencode-zen-C/big-pickle';
}

function getFallbackChain(preferredModel?: string): string[] {
  const state = loadGGAState();
  const chain: string[] = [];

  // Add preferred model first if specified and not exhausted
  if (preferredModel && !state.exhaustedProviders.includes(preferredModel)) {
    chain.push(preferredModel);
  }

  // Add current detected model
  const detected = getDetectedModel();
  if (!chain.includes(detected) && !state.exhaustedProviders.includes(detected)) {
    chain.push(detected);
  }

  // Add default chain
  for (const provider of DEFAULT_PROVIDER_CHAIN) {
    if (!chain.includes(provider.id) && !state.exhaustedProviders.includes(provider.id)) {
      chain.push(provider.id);
    }
  }

  return chain;
}

// =============================================================================
// CORE DELEGATION WITH SWITCHING
// =============================================================================

type AttemptResult =
  | { success: false; error: string }
  | {
      success: true;
      output: string;
      observedModel: string | null;
      llmCalled: boolean;
      executionKind: string;
    };

const unverified = {
  model: 'none',
  observedModel: null,
  llmCalled: null,
  executionKind: null,
};

function checkReceipt(
  code: number | null,
  stdout: string,
  stderr: string,
  requestId: string,
  provider: string,
  options: GGADelegationOptions,
): AttemptResult {
  const invalid: AttemptResult = { success: false, error: 'Invalid delegation receipt' };
  const markers = [...stdout.matchAll(/^=== Delegation Result ===\r?$/gm)];
  if (markers.length === 0 && code !== 0) {
    // A launcher failure can precede a receipt. Keep quota/auth classification.
    return {
      success: false,
      error: stderr.trim() || stdout.trim() || `Process exited with code ${code}`,
    };
  }
  if (markers.length !== 1) return invalid;
  const [marker] = markers;
  let receipt: Record<string, unknown>;
  try {
    receipt = JSON.parse(stdout.slice(marker.index! + marker[0].length).trim());
  } catch {
    return invalid;
  }
  if (
    receipt?.requestId !== requestId ||
    receipt.agent !== options.agent ||
    receipt.requestedModel !== provider ||
    receipt.contextChars !== (options.context?.length ?? 0)
  )
    return invalid;
  if (
    code !== 0 &&
    receipt.success === false &&
    typeof receipt.error === 'string' &&
    receipt.error.trim()
  ) {
    return { success: false, error: receipt.error };
  }
  if (
    code !== 0 ||
    receipt.success !== true ||
    receipt.error !== undefined ||
    typeof receipt.model !== 'string' ||
    !receipt.model.trim() ||
    typeof receipt.output !== 'string' ||
    [...receipt.output.matchAll(/^=== JSON OUTPUT ===\r?$/gm)].length !== 1
  )
    return invalid;
  const { envelope } = parseNativeResult(receipt.output);
  if (
    !envelope ||
    envelope.success !== true ||
    'error' in envelope ||
    nativeResultFailure(receipt.output) ||
    typeof envelope.llmCalled !== 'boolean' ||
    envelope.llmCalled !== receipt.llmCalled ||
    typeof envelope.executionKind !== 'string' ||
    envelope.executionKind !== receipt.executionKind ||
    ('agent' in envelope && envelope.agent !== options.agent)
  )
    return invalid;
  const { llmCalled, executionKind } = envelope;
  let observedModel: string | null = null;
  if (llmCalled) {
    if (
      executionKind !== 'editorial-text' ||
      options.agent !== 'editorial-agent' ||
      typeof receipt.reportedModel !== 'string' ||
      /^(?:none|unknown|default)?$/i.test(receipt.reportedModel.trim()) ||
      receipt.reportedModel !== envelope.model
    )
      return invalid;
    observedModel = receipt.reportedModel;
  } else if (
    receipt.reportedModel !== undefined ||
    options.agent === 'editorial-agent' ||
    (executionKind === 'e2e-smoke'
      ? options.agent !== 'e2e-agent'
      : !('agent' in envelope) ||
        envelope.model !== receipt.model ||
        executionKind !==
          (options.agent === 'sdd-verify'
            ? 'deterministic-verification'
            : 'deterministic-domain-analysis'))
  )
    return invalid;
  return { success: true, output: stdout.trim(), observedModel, llmCalled, executionKind };
}

/**
 * Execute with a specific provider
 */
async function executeWithProvider(
  options: GGADelegationOptions,
  provider: string,
  attempt: number,
): Promise<AttemptResult> {
  return new Promise((resolve) => {
    const delegatorPath = join(ROOT, 'src', 'orchestration', 'agent-delegator.ts');

    log('info', `[Attempt ${attempt}] Executing with provider: ${provider}`);

    // argv-array spawn via `node --import tsx`: no shell string, no quoting
    // hazards, hidden on Windows.
    const requestId = randomUUID();
    const args = [
      '--agent',
      options.agent,
      '--task',
      options.task,
      '--model',
      provider,
      '--gga-id',
      requestId,
    ];
    if (options.context) args.push('--context-stdin');

    const child = runNpxTsx(delegatorPath, args, {
      cwd: ROOT,
      env: {
        GGA_ACTIVE_PROVIDER: provider,
        GGA_ATTEMPT: String(attempt),
        FORCE_MODEL: provider,
        AGENT_MODEL: provider,
      },
      timeout: options.timeout || 300000,
    });

    let stdout = '';
    let stderr = '';
    child.stdin?.on('error', () => resolve({ success: false, error: 'Context pipe closed' }));
    child.stdin?.end(options.context);

    child.stdout?.setEncoding('utf8').on('data', (data) => {
      stdout += data;
    });

    child.stderr?.on('data', (data) => {
      stderr += data.toString();
    });

    child.on('close', (code) => {
      resolve(checkReceipt(code, stdout, stderr, requestId, provider, options));
    });

    child.on('error', (error) => {
      resolve({ success: false, error: error.message });
    });
  });
}

/**
 * @deprecated Use route-and-delegate for new tasks. See docs/gga-system.md.
 */
export async function GuardianAngel(options: GGADelegationOptions): Promise<GGADelegationResult> {
  const startTime = Date.now();
  const state = loadGGAState();

  log('info', `=== GGA Delegation Started ===`);
  log('info', `Agent: ${options.agent}`);
  log('info', `Task: ${options.task.substring(0, 100)}${options.task.length > 100 ? '...' : ''}`);

  // Build fallback chain
  const chain = options.fallbackChain || getFallbackChain(options.preferredModel);

  if (chain.length === 0) {
    const error = 'All providers exhausted - no fallback chain available';
    log('error', error);
    return {
      success: false,
      output: '',
      error,
      ...unverified,
      requestedModel: null,
      duration: Date.now() - startTime,
      attempts: 0,
      switchOccurred: false,
      exhaustedProviders: state.exhaustedProviders,
    };
  }

  log('info', `Fallback chain: ${chain.join(' → ')}`);

  const originalProvider = chain[0];
  let switchOccurred = false;
  const exhaustedProviders: string[] = [...state.exhaustedProviders];
  let lastError: string | undefined;

  for (let i = 0; i < chain.length; i++) {
    const provider = chain[i];
    const attempt = i + 1;

    if (i > 0) {
      switchOccurred = true;
      log('info', `Auto-switching to provider: ${provider} (attempt ${attempt}/${chain.length})`);
    }

    try {
      const result = await executeWithProvider(options, provider, attempt);

      if (result.success) {
        log(
          'info',
          `✓ ${result.executionKind} (observed model: ${result.observedModel ?? 'none'})`,
        );

        // Record switch if occurred
        if (switchOccurred && result.llmCalled) {
          state.switchHistory.push({
            timestamp: new Date().toISOString(),
            from: originalProvider,
            to: provider,
            reason: lastError || 'auto-recovery',
          });
          state.currentProvider = provider;
        }

        // Mark exhausted providers if we switched
        if (switchOccurred) {
          for (let j = 0; j < i; j++) {
            if (!exhaustedProviders.includes(chain[j])) {
              exhaustedProviders.push(chain[j]);
            }
          }
          state.exhaustedProviders = exhaustedProviders;
        }

        saveGGAState(state);

        return {
          success: true,
          output: result.output || '',
          model: result.observedModel ?? 'none',
          observedModel: result.observedModel,
          requestedModel: provider,
          llmCalled: result.llmCalled,
          executionKind: result.executionKind,
          originalModel: switchOccurred ? originalProvider : undefined,
          duration: Date.now() - startTime,
          attempts: attempt,
          switchOccurred,
          exhaustedProviders,
        };
      }

      // Check if should switch
      const switchCheck = checkSwitchTrigger(result.error || '');

      if (switchCheck.shouldSwitch && switchCheck.reason) {
        lastError = result.error;
        log('warn', `Provider ${provider} failed (${switchCheck.reason}): ${result.error}`);

        // Mark as exhausted
        if (!exhaustedProviders.includes(provider)) {
          exhaustedProviders.push(provider);
        }

        state.health[provider] = {
          provider: provider.split('/')[0] || 'unknown',
          model: provider,
          status: 'unavailable',
          lastChecked: new Date().toISOString(),
          consecutiveErrors: (state.health[provider]?.consecutiveErrors || 0) + 1,
          quotaExhausted:
            switchCheck.reason.includes('quota') || switchCheck.reason.includes('credit'),
        };

        continue; // Try next provider
      }

      // Non-switchable error
      log('error', `Non-recoverable error with ${provider}: ${result.error}`);
      return {
        success: false,
        output: '',
        error: result.error,
        ...unverified,
        requestedModel: provider,
        duration: Date.now() - startTime,
        attempts: attempt,
        switchOccurred,
        exhaustedProviders,
      };
    } catch (error) {
      const errorStr = String(error);
      lastError = errorStr;
      log('error', `Exception with ${provider}: ${errorStr}`);

      const switchCheck = checkSwitchTrigger(errorStr);

      if (switchCheck.shouldSwitch && i < chain.length - 1) {
        if (!exhaustedProviders.includes(provider)) {
          exhaustedProviders.push(provider);
        }
        continue;
      }

      return {
        success: false,
        output: '',
        error: errorStr,
        ...unverified,
        requestedModel: provider,
        duration: Date.now() - startTime,
        attempts: attempt,
        switchOccurred: i > 0,
        exhaustedProviders,
      };
    }
  }

  // All providers exhausted
  const finalError = `All providers exhausted. Last error: ${lastError || 'Unknown'}`;
  log('error', finalError);

  state.exhaustedProviders = exhaustedProviders;
  saveGGAState(state);

  return {
    success: false,
    output: '',
    error: finalError,
    ...unverified,
    requestedModel: chain.at(-1) ?? null,
    duration: Date.now() - startTime,
    attempts: chain.length,
    switchOccurred,
    exhaustedProviders,
  };
}

// =============================================================================
// CONVENIENCE METHODS
// =============================================================================

/**
 * @deprecated Legacy alias of GuardianAngel. See docs/gga-system.md.
 */
export const delegate = GuardianAngel;

// =============================================================================
// UTILITY EXPORTS (required for module interface)
// =============================================================================

/**
 * Check provider health status
 */
export function checkProviderHealth(providerName: string): ProviderHealth | null {
  const state = loadGGAState();
  return state.health[providerName] || null;
}

/**
 * Reset exhausted providers list
 */
export function resetProviders(): void {
  const state = loadGGAState();
  state.exhaustedProviders = [];
  state.health = {};
  state.lastUpdated = new Date().toISOString();
  saveGGAState(state);
  log('info', 'Provider health reset - all providers available');
}

/**
 * Get current provider
 */
export function getCurrentProvider(): string {
  const state = loadGGAState();
  return state.currentProvider;
}

/**
 * Get switch history
 */
export function getSwitchHistory(): GGAState['switchHistory'] {
  const state = loadGGAState();
  return state.switchHistory;
}

// =============================================================================
// CLI
// =============================================================================

function cli(): void {
  const args = process.argv.slice(2);
  const command = args[0];

  switch (command) {
    case 'delegate': {
      const agentIndex = args.indexOf('--agent');
      const taskIndex = args.indexOf('--task');

      if (agentIndex === -1 || taskIndex === -1) {
        console.error(
          'Usage: delegate --agent <name> --task "<description>" [--preferred-model <model>]',
        );
        process.exit(1);
      }

      const options: GGADelegationOptions = {
        agent: args[agentIndex + 1],
        task: args[taskIndex + 1],
      };

      const preferredIndex = args.indexOf('--preferred-model');
      if (preferredIndex > -1) {
        options.preferredModel = args[preferredIndex + 1];
      }

      const contextIndex = args.indexOf('--context');
      if (contextIndex > -1) {
        options.context = args[contextIndex + 1];
      }

      void (async () => {
        const result = await GuardianAngel(options);
        console.log(JSON.stringify(result, null, 2));
        process.exit(result.success ? 0 : 1);
      })();
      break;
    }

    case 'status': {
      const state = loadGGAState();
      console.log('\n=== GGA Status ===\n');
      console.log(`Current Provider: ${state.currentProvider}`);
      console.log(
        `Exhausted Providers: ${state.exhaustedProviders.length > 0 ? state.exhaustedProviders.join(', ') : 'none'}`,
      );
      console.log(`\nHealth Status:`);
      for (const [provider, health] of Object.entries(state.health)) {
        const quotaStatus = health.quotaExhausted ? ' [QUOTA EXHAUSTED]' : '';
        console.log(
          `  ${provider}: ${health.status} (${health.consecutiveErrors} errors)${quotaStatus}`,
        );
      }
      console.log(`\nRecent Switches (last 5):`);
      state.switchHistory.slice(-5).forEach((switch_) => {
        console.log(`  ${switch_.timestamp}: ${switch_.from} → ${switch_.to} (${switch_.reason})`);
      });
      break;
    }

    case 'reset':
      resetProviders();
      console.log('Provider health reset complete.');
      break;

    case 'health': {
      const providerArg = args[1];
      if (!providerArg) {
        console.error('Usage: health <provider-id>');
        process.exit(1);
      }
      const health = checkProviderHealth(providerArg);
      if (health) {
        console.log(JSON.stringify(health, null, 2));
      } else {
        console.log(`No health data for provider: ${providerArg}`);
      }
      break;
    }

    default:
      console.log(`
Guardian Angel (GGA) - deprecated. For new tasks use delegate:run -- --task "<task>".

Commands:
  delegate --agent <name> --task "<task>" [--preferred-model <model>] [--context "..."]
    Execute task with automatic provider switching on failure
    Use only shareable context with deterministic helpers. CLI input and output can be visible.
    requestedModel is a routing choice. model is the observed model or "none" without evidence.

  status
    Show current provider, exhausted providers, health status, and switch history

  reset
    Reset exhausted providers list

  health <provider-id>
    Check health for specific provider

Migration: docs/gga-system.md

Environment Variables:
  GGA_MODEL, ORCHESTRATOR_MODEL, AGENT_MODEL, FORCE_MODEL - Override detected model
  GGA_ACTIVE_PROVIDER - Set during delegation (internal use)

Features:
  ✓ Auto-detects quota/credit exhaustion ("Free usage exceeded")
  ✓ Switches to next available provider automatically
  ✓ Tracks provider health
  ✓ Persistent state across sessions
  ✓ Inspired by gentle-ai's GGA component
`);
  }
}

// Run CLI if executed directly
import { pathToFileURL } from 'url';
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  cli();
}

// Export everything for module use
// Note: Functions are exported above with 'export function'
export type { GGADelegationOptions, GGADelegationResult, ProviderHealth };
