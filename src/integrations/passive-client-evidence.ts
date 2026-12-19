import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { readJsonOrNull } from '../core/json-io.js';
import { selectorContinuity } from '../ml/model-session-state.js';
import { antigravityObservation } from '../tokens/token-safety.js';
import { zcodeRolloutDir, type ZcodeRolloutRecord } from '../tokens/token-ingest/readers.js';

// Compare reported totals only. Never adjust accounting or infer billing from these identities.
export function zcodeCacheEvidence(dir: string | null) {
  if (!dir) return { status: 'unavailable' } as const;
  try {
    return { status: 'sampled', ...sampleRollouts(dir) } as const;
  } catch (error) {
    return {
      status: 'unavailable',
      code: (error as NodeJS.ErrnoException).code ?? 'read-error',
    } as const;
  }
}

type LocalRecord = ZcodeRolloutRecord & {
  response?: {
    providerMetadata?: { anthropic?: { usage?: { cache_read_input_tokens?: unknown } } };
  };
};

function sampleRollouts(dir: string) {
  const sample = {
    requests: 0,
    cacheReads: 0,
    included: 0,
    additive: 0,
    other: 0,
    skipped: 0,
    webFetchRequests: 0,
    mainTurnsWithSession: 0,
    mainTurnsWithSessionAndReads: 0,
    providerReadComparisons: 0,
    providerReadMismatches: 0,
  };
  const seen = new Set<string>();
  let budget = 8 * 1024 * 1024;
  const files = readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && /^model-io-.*\.jsonl$/.test(entry.name))
    .map((entry) => {
      const file = join(dir, entry.name);
      return { file, stat: statSync(file) };
    })
    .sort((a, b) => b.stat.mtimeMs - a.stat.mtimeMs);
  for (const { file, stat } of files) {
    if (stat.size > budget) {
      sample.skipped++;
      continue;
    }
    budget -= stat.size;
    for (const line of readFileSync(file, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      let record: LocalRecord;
      try {
        record = JSON.parse(line) as LocalRecord;
      } catch {
        sample.skipped++;
        continue;
      }
      const usage = record?.response?.usage;
      if (!usage || typeof record.requestId !== 'string' || !record.requestId) {
        sample.skipped++;
        continue;
      }
      if (seen.has(record.requestId)) continue;
      const {
        inputTokens: input,
        outputTokens: output,
        totalTokens: total,
        cacheReadTokens: read,
        cacheWriteTokens: write,
      } = usage;
      if (
        typeof input !== 'number' ||
        typeof output !== 'number' ||
        typeof total !== 'number' ||
        typeof read !== 'number' ||
        ![input, output, total, read, write].every((n) => Number.isSafeInteger(n) && Number(n) >= 0)
      ) {
        sample.skipped++;
        continue;
      }
      seen.add(record.requestId);
      sample.requests++;
      if (record.querySource === 'web_fetch_processing') sample.webFetchRequests++;
      if (
        record.querySource === 'main_turn' &&
        typeof record.sessionId === 'string' &&
        record.sessionId.trim()
      ) {
        sample.mainTurnsWithSession++;
        if (read > 0) sample.mainTurnsWithSessionAndReads++;
      }
      const providerRead =
        record.response?.providerMetadata?.anthropic?.usage?.cache_read_input_tokens;
      if (
        typeof providerRead === 'number' &&
        Number.isSafeInteger(providerRead) &&
        providerRead >= 0
      ) {
        sample.providerReadComparisons++;
        if (providerRead !== read) sample.providerReadMismatches++;
      }
      if (!read) continue;
      sample.cacheReads++;
      if (write !== 0) sample.other++;
      else if (total === input + output && read <= input) sample.included++;
      else if (total === input + output + read) sample.additive++;
      else sample.other++;
    }
  }
  return sample;
}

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
    zcodeLocalCache: zcodeCacheEvidence(zcodeRolloutDir()),
  };
}
