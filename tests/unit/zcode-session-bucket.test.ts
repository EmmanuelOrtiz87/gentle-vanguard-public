import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { readZcodeRollout } from '../../src/tokens/token-ingest/readers.ts';

/**
 * `model-io-no-session.jsonl` no identifica sesión. Antes caía bajo el id
 * `no-session` (basename) para SIEMPRE: días de uso se mezclaban en una sesión
 * ficticia eterna. El fallback ahora es un bucket diario declarado.
 */
test('zcode: no-session se agrupa por día, no en una sesión eterna', () => {
  const prevUserProfile = process.env.USERPROFILE;
  const home = mkdtempSync(join(tmpdir(), 'zcode-bucket-'));
  try {
    const rollout = join(home, '.zcode', 'cli', 'rollout');
    mkdirSync(rollout, { recursive: true });
    const record = (completedAt: string, requestId: string) =>
      JSON.stringify({
        requestId,
        completedAt,
        model: { modelId: 'GLM-5.3-Flash' },
        response: { usage: { inputTokens: 10, outputTokens: 5 } },
      });
    writeFileSync(
      join(rollout, 'model-io-no-session.jsonl'),
      [record('2026-12-01T10:00:00Z', 'r1'), record('2026-11-30T22:00:00Z', 'r2')].join('\n'),
      'utf8',
    );
    writeFileSync(
      join(rollout, 'model-io-abc123.jsonl'),
      [record('2026-12-01T11:00:00Z', 'r3')].join('\n'),
      'utf8',
    );
    process.env.USERPROFILE = home;
    const { txns } = readZcodeRollout(0);
    const byRequest = new Map(txns.map((t) => [t.messageId, t.sessionId]));
    assert.equal(byRequest.get('zcode:r1'), 'zcode-nosession-2026-12-01');
    assert.equal(byRequest.get('zcode:r2'), 'zcode-nosession-2026-11-30');
    assert.equal(byRequest.get('zcode:r3'), 'abc123');
  } finally {
    if (prevUserProfile === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = prevUserProfile;
    rmSync(home, { recursive: true, force: true });
  }
});
