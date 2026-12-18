/**
 * Hosts CLI que sirven modelos FUERA del HTTP de OpenCode: un target con
 * provider en este set no es sondeable por `{baseURL}/chat/completions` y su
 * servicio lo verifica el doctor del host (`codex:doctor`, `token:safety`,
 * ...). Clasificarlo NOT_FOUND fabricaba un UNKNOWN eterno mientras el
 * substrate real servia (regresión 2026-11-27: streak exit=2 de ~21 h).
 */
export const EXTERNAL_SUBSTRATE_PROVIDERS = new Set([
  'codex',
  'zcode',
  'kimi',
  'minimax',
  'qoder',
  'copilot',
  'antigravity',
  'claude',
]);
