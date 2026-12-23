import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';

test('public distribution excludes the retired provider and optional scorer', () => {
  for (const file of [
    'src/cli/fix-kilocode-bedrock.ts',
    'protected/scripts/fix-kilocode-bedrock.ps1.enc',
    'protected/src/cli/fix-kilocode-bedrock.ts.enc',
    'skills/ai-provenance/scripts/score_synthid.py',
    'skills/ai-provenance/scripts/setup_synthid.sh',
    'skills/ai-provenance/scripts/requirements-synthid-scorer.txt',
  ]) {
    assert.equal(existsSync(file), false, file);
  }
  assert.doesNotMatch(
    readFileSync('package.json', 'utf8'),
    /kilocode:bedrock:fix|fix-kilocode-bedrock/,
  );
  assert.doesNotMatch(readFileSync('src/config/config-service.ts', 'utf8'), /LITELLM_/);
});
