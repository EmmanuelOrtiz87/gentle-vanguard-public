import { probeEngramFts } from '../../knowledge/engram-rag-reindex.js';
// Rebuild actions (F2.5 split): ML Embeddings rebuild + Engram FTS verification.
// Extracted verbatim from src/core/maintenance-watchtower.ts — no logic changes.

import { join } from 'path';
import { runSync } from '../run-command.js';
import { getEffectiveProcessTimeout } from '../timeout-config.js';
import { addResult, quiet, ROOT } from './context.js';
import { fileExists } from './helpers.js';
const logger = log('CORE-WATCHTOWER-REBUILD');
import { log } from '../../utils/logger.js';

// ─── Rebuild Actions ────────────────────────────────────────────────────────

export async function rebuildMlEmbeddings() {
  if (!quiet) logger.info('  [Rebuild] ML Embeddings...');
  const skillEmbedder = join(ROOT, 'src/skills/skill-embedder.ts');
  if (fileExists(skillEmbedder)) {
    try {
      const r = runSync('npx', ['tsx', 'src/skills/skill-embedder.ts'], {
        cwd: ROOT,
        stdio: 'pipe',
        timeout: getEffectiveProcessTimeout('long_running'),
      });
      addResult('ml-embeddings', 'rebuild', r.status === 0 ? 'PASS' : 'FAIL', 'Completed', 'ok');
    } catch (e: unknown) {
      addResult(
        'ml-embeddings',
        'rebuild',
        'FAIL',
        `Error: ${e instanceof Error ? e.message : String(e)}`,
        'manual',
        true,
      );
    }
  } else {
    addResult('ml-embeddings', 'rebuild', 'SKIP', 'Not found', 'manual');
  }
}

export async function reindexEngramRag() {
  const probe = probeEngramFts();
  addResult(
    'engram',
    'FTS5',
    probe.status,
    probe.reason,
    probe.status === 'PASS' ? 'ok' : 'verify',
  );
}
