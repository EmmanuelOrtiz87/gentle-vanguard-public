import { existsSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { readJsonOrNull } from '../core/json-io.js';
import { selectorContinuity } from '../ml/model-session-state.js';
import { antigravityObservation } from '../tokens/token-safety.js';
export function antigravityDeclarations(config: string) {
  const settings = readJsonOrNull<{ aiSettings?: Record<string, unknown> }>(config)?.aiSettings;
  const temperature = settings?.temperature;
  const maxTokens = settings?.maxTokens;
  return {
    temperature:
      typeof temperature === 'number' && Number.isFinite(temperature) ? temperature : null,
    maxTokens:
      typeof maxTokens === 'number' && Number.isSafeInteger(maxTokens) && maxTokens > 0
        ? maxTokens
        : null,
    localFirst: typeof settings?.localFirst === 'boolean' ? settings.localFirst : null,
    planFirstForComplex:
      typeof settings?.planFirstForComplex === 'boolean' ? settings.planFirstForComplex : null,
  };
}

export function passiveClientEvidence(root: string) {
  const config = join(root, '.antigravity', 'config.json');
  const { lastModified, effectiveness } = antigravityObservation(
    root,
    join(homedir(), '.gemini', 'antigravity', 'conversation_summaries.db'),
  );
  const selectorReads = selectorContinuity(root);
  return {
    selectorReads,
    pendingSelectorReads: selectorReads.reduce((sum, row) => sum + row.remainingForTwo, 0),
    antigravity: {
      workspace: effectiveness.status,
      lastModified,
      afterProjectConfig:
        lastModified && existsSync(config)
          ? Date.parse(lastModified) > statSync(config).mtimeMs
          : null,
      declaredParameters: antigravityDeclarations(config),
      runtimeParameters: 'unverified',
    },
  };
}
