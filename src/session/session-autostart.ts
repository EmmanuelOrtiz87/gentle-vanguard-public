#!/usr/bin/env node
/**
 * session-autostart.ts — Entry point for AGENTS.md compatibility
 *
 * The actual implementation lives at src/core/session-autostart.ts.
 * This file exists so the AGENTS.md command `npx tsx src/session/session-autostart.ts`
 * resolves correctly.
 *
 * CACHE (2026-11-27): el auto-init del response cache semántico quedó en
 * opt-in (CACHE_CONFIG.enabled=false — operó en pérdida sin un solo hit en
 * meses). Las capas de cache semántico huérfanas (orchestrator-cache-wrapper,
 * orchestrator-cache-plugin, cache-hook-system, response-cache-orchestrator)
 * fueron DEPRECADAS: el estándar de cache del stack es (1) provider-side,
 * (2) el cache read-only del puente MCP (src/tools/mcp-cache.ts +
 * config/mcp-cache-policy.json), (3) wrapLLMCall para cualquier call site
 * LLM determinista futuro.
 */

// Auto-init del response cache semántico: opt-in (enabled=false, ver
// src/core/session-cache-auto.ts). El import se conserva para que cualquier
// consumidor opt-in encuentre la instancia inicializada.
import '../core/session-cache-auto.js';

// Delegate to the core implementation
import '../core/session-autostart.js';
