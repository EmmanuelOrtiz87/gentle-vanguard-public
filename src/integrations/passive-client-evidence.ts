import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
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

function sampleRollouts(dir: string) {
  const sample = { requests: 0, cacheReads: 0, included: 0, additive: 0, other: 0, skipped: 0 };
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
      let record: ZcodeRolloutRecord;
      try {
        record = JSON.parse(line) as ZcodeRolloutRecord;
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

export function passiveClientEvidence(root: string) {
  const config = join(root, '.antigravity', 'config.json');
  const { lastModified, effectiveness } = antigravityObservation(
    root,
    join(homedir(), '.gemini', 'antigravity', 'conversation_summaries.db'),
  );
  return {
    selectorReads: selectorContinuity(root),
    antigravity: {
      workspace: effectiveness.status,
      lastModified,
      afterProjectConfig:
        lastModified && existsSync(config)
          ? Date.parse(lastModified) > statSync(config).mtimeMs
          : null,
      runtimeParameters: 'unverified',
    },
    zcodeLocalCache: zcodeCacheEvidence(zcodeRolloutDir()),
  };
}
