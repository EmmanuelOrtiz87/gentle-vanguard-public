#!/usr/bin/env node
/**
 * Pre-Process Input Pipeline — UNIVERSAL Token Optimization Entry Point
 *
 * Chains input transformations before submission:
 * 1. Privacy Gateway — PII/secret sanitization
 * 2. Prompt Compression — token optimization (skill-aware + budget-aware)
 * 3. Token Budget Check — verify against daily/session limits
 * 4. Auto-Optimization — apply economy mode if budget low
 *
 * This pipeline runs AUTOMATICALLY for EVERY interaction, regardless of agent/tool.
 * Works transversally: Claude, OpenCode, Cline, Cursor, or any LLM interface.
 *
 * Usage:
 *   npx tsx src/tools/pre-process-input.ts --input "prompt text" [--skill react-19]
 *   npx tsx src/tools/pre-process-input.ts --input "..." --workspace-root . --skill security-skill
 *   npx tsx src/tools/pre-process-input.ts --input "..." --auto-optimize
 */

import { createHash } from 'crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'fs';
import { resolve } from 'path';
import { pathToFileURL } from 'url';
import { compressPrompt } from '../compression/prompt-compression.js';
import { runNpxTsxSync } from '../core/run-command.js';
import { processPrivacyInput } from '../security/privacy-gateway.js';
// getOutputConfig imported for future use in budget-aware optimization
import { enforceChatLevel, ChatLevel } from '../orchestration/chat-level-enforcer.js';

// Proactive Intelligence integration
import { recall, formatRecall } from '../knowledge/engram-recall.js';
import { longChatReminder } from '../session/session-reminders.js';
import { recommendTask } from '../ml/model-enforcer.js';

interface ProactiveSuggestion {
  id: string;
  type: 'skill' | 'command' | 'context' | 'reminder' | 'action';
  title: string;
  description: string;
  priority: 'low' | 'medium' | 'high' | 'critical';
  confidence: number;
  action: string;
}

interface PIResponse {
  patterns: number;
  suggestions: number;
  autoApply: number;
  confidence: number;
  suggestionList: ProactiveSuggestion[];
}

interface ParsedArgs {
  input: string;
  workspaceRoot: string;
  skill: string;
  skipCompression: boolean;
  json: boolean;
}

interface ProactiveCacheEntry {
  createdAt: number;
  response: PIResponse;
}

function parseArgs(): ParsedArgs {
  const args = process.argv.slice(2);
  let input = '';
  let workspaceRoot = '.';
  let skill = '';
  let skipCompression = false;
  let json = false;

  for (let i = 0; i < args.length; i++) {
    switch (args[i]) {
      case '--input':
        input = args[++i] ?? '';
        break;
      case '--workspace-root':
        workspaceRoot = args[++i] ?? '.';
        break;
      case '--skill':
        skill = args[++i] ?? '';
        break;
      case '--skip-compression':
        skipCompression = true;
        break;
      case '--json':
        json = true;
        break;
    }
  }

  if (!input) {
    console.error('--input is required');
    process.exit(1);
  }

  return { input, workspaceRoot, skill, skipCompression, json };
}

type PrivacyDecision = { status: 'ok'; sanitized: string } | { status: 'blocked' | 'error' };

function privacyDecision(response: unknown, exit: number | null): PrivacyDecision {
  if (!response || typeof response !== 'object' || !('status' in response))
    return { status: 'error' };
  if (response.status === 'BLOCKED') return { status: 'blocked' };
  if (
    exit !== 0 ||
    response.status !== 'OK' ||
    !('sanitized' in response) ||
    typeof response.sanitized !== 'string' ||
    !response.sanitized.trim()
  )
    return { status: 'error' };
  return { status: 'ok', sanitized: response.sanitized };
}

function applyPrivacyGateway(input: string, workspaceRoot: string): PrivacyDecision {
  try {
    if (resolve(workspaceRoot) === resolve(process.cwd())) {
      return privacyDecision(processPrivacyInput(input, 'prompt'), 0);
    }
    const gatewayPath = resolve(workspaceRoot, 'src/security/privacy-gateway.ts');
    const result = runNpxTsxSync(gatewayPath, ['--text', input, '--as-json'], {
      cwd: workspaceRoot,
      timeout: 15000,
    });

    return privacyDecision(JSON.parse(result.stdout), result.status);
  } catch {
    // Los mensajes de la pasarela pueden incluir fragmentos del texto rechazado.
    return { status: 'error' };
  }
}

function applyPromptCompression(input: string, skill: string): string {
  try {
    const effectiveSkill = skill || 'default';
    const result = compressPrompt(input, effectiveSkill);

    if (!result.compressed || result.compressed.trim().length === 0) {
      return input; // fallback: return original if compression yielded empty
    }

    // Only return compressed if it's actually smaller
    if (result.compressed.length < input.length) {
      return result.compressed;
    }
    return input;
  } catch {
    return input; // fallback: return original on error
  }
}

function getProactiveSuggestions(workspaceRoot: string): PIResponse | null {
  const ttlMs = Number(process.env.GV_PREPROCESS_PROACTIVE_TTL_MS ?? 60_000);
  if (ttlMs <= 0) return null;

  const cacheDir = resolve(workspaceRoot, '.runtime', 'pre-process');
  const cachePath = resolve(
    cacheDir,
    `proactive-${createHash('sha256').update(resolve(workspaceRoot)).digest('hex').slice(0, 16)}.json`,
  );

  try {
    if (existsSync(cachePath)) {
      const cached = JSON.parse(readFileSync(cachePath, 'utf8')) as ProactiveCacheEntry;
      if (Date.now() - cached.createdAt < ttlMs && cached.response) return cached.response;
    }
  } catch {
    // A corrupt or stale cache must never block the current interaction.
  }

  try {
    const piePath = resolve(workspaceRoot, 'src/ml/proactive-intelligence-engine.ts');
    const result = runNpxTsxSync(piePath, ['--suggest', '--quiet'], {
      cwd: workspaceRoot,
      timeout: 10000,
    });

    if (result.status !== 0 || !result.stdout?.trim()) return null;

    const parsed = JSON.parse(result.stdout.trim());
    const response: PIResponse = {
      patterns: parsed.patterns ?? 0,
      suggestions: parsed.suggestions ?? 0,
      autoApply: parsed.autoApply ?? 0,
      confidence: parsed.confidence ?? 0,
      suggestionList: parsed.suggestionList ?? [],
    };
    try {
      mkdirSync(cacheDir, { recursive: true });
      const temporaryPath = `${cachePath}.${process.pid}.tmp`;
      writeFileSync(temporaryPath, JSON.stringify({ createdAt: Date.now(), response }), 'utf8');
      renameSync(temporaryPath, cachePath);
    } catch {
      // Suggestions are advisory; cache persistence is best effort.
    }
    return response;
  } catch {
    return null;
  }
}

function checkTokenBudget(): { shouldOptimize: boolean; level: ChatLevel } {
  try {
    // Check if we should auto-escalate to economy mode
    const tokenBudgetFile = resolve(process.cwd(), '.session', 'token-budget.json');
    if (require('fs').existsSync(tokenBudgetFile)) {
      const budget = JSON.parse(require('fs').readFileSync(tokenBudgetFile, 'utf-8'));
      const pctUsed = budget.pctUsed ?? 0;
      if (pctUsed > 80) {
        return { shouldOptimize: true, level: 'chat-compact' };
      }
      if (pctUsed > 60) {
        return { shouldOptimize: true, level: 'chat-balanced' };
      }
    }
    return { shouldOptimize: false, level: 'chat-balanced' };
  } catch {
    return { shouldOptimize: false, level: 'chat-balanced' };
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { input, workspaceRoot, skill, skipCompression, json } = parseArgs();
  const startTime = Date.now();

  // Stage 1: Privacy Gateway
  const decision = applyPrivacyGateway(input, workspaceRoot);
  if (decision.status !== 'ok') {
    const blocked = decision.status === 'blocked';
    if (json) console.log(JSON.stringify({ status: decision.status }));
    else
      console.error(
        blocked
          ? 'Entrada bloqueada por privacidad.'
          : 'No se pudo verificar la privacidad de la entrada.',
      );
    process.exit(blocked ? 1 : 2);
  }
  let output = decision.sanitized;

  // Stage 2: Prompt Compression
  if (!skipCompression) {
    output = applyPromptCompression(output, skill);
  }

  // Stage 3: Token Budget Check & Auto-Optimization
  const budgetCheck = checkTokenBudget();
  let chatLevelApplied = false;

  if (budgetCheck.shouldOptimize && !skipCompression) {
    try {
      const enforced = enforceChatLevel(output, budgetCheck.level);
      if (enforced.wasEnforced) {
        output = enforced.enforced;
        chatLevelApplied = true;
      }
    } catch {
      // Continue with original output if enforcement fails
    }
  }

  // Stage 4: Proactive Intelligence - Get contextual suggestions
  const proactiveSuggestions = getProactiveSuggestions(workspaceRoot);

  // Stage 5: Engram recall — las lecciones que el stack ya aprendió, devueltas
  // al agente. Sin esto, Engram es un cementero (128 escrituras / 7 búsquedas):
  // el conocimiento se acumulaba sin recuperarse nunca.
  const recalled = recall(decision.sanitized, { workspaceRoot });
  const sessionReminder = longChatReminder(workspaceRoot, true);

  let modelRecommendation = null;
  if (
    json &&
    resolve(workspaceRoot) === process.cwd() &&
    existsSync(resolve(workspaceRoot, 'config/model-health-registry.json'))
  ) {
    try {
      modelRecommendation = recommendTask(output);
    } catch {
      console.warn('[selector] No se pudo estimar el contexto de la tarea');
    }
  }
  const durationMs = Date.now() - startTime;

  if (json) {
    console.log(
      JSON.stringify({
        status: 'ok',
        modelRecommendation,
        originalLength: input.length,
        outputLength: output.length,
        compressed: output.length < input.length,
        chatLevelApplied,
        budgetOptimized: budgetCheck.shouldOptimize,
        sessionReminder,
        proactiveSuggestions: proactiveSuggestions?.suggestions ?? 0,
        proactiveConfidence: proactiveSuggestions?.confidence ?? 0,
        engramRecall: {
          query: recalled.query,
          lessons: recalled.lessons.length,
          source: recalled.source,
          reason: recalled.reason ?? null,
        },
        durationMs,
        output,
      }),
    );
  } else {
    // Show proactive suggestions if available
    if (proactiveSuggestions && proactiveSuggestions.suggestions > 0) {
      console.error('\n[PROACTIVE INTELLIGENCE] Contextual Suggestions:');
      for (const s of proactiveSuggestions.suggestionList?.slice(0, 3) ?? []) {
        if (s.confidence >= 0.5) {
          console.error(`  • ${s.title} (${(s.confidence * 100).toFixed(0)}% confidence)`);
          console.error(`    ${s.description}`);
        }
      }
      console.error('');
    }
    // Lecciones previas relevantes (Engram): el agente no depende de acordarse
    // de buscar; el hook le devuelve lo que ya se aprendió.
    for (const line of formatRecall(recalled)) console.error(line);
    if (sessionReminder) console.error('[SESSION-REMINDER] ' + sessionReminder);
    console.log(output);
  }
}
