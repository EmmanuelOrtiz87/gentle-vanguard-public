import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { removePrivatePublicSources } from '../../src/infrastructure/public-source-boundary.js';
import { isExcludedPath } from '../../src/installer/payload.js';

describe('public source boundary', () => {
  it('removes private-only TypeScript modules while preserving public source', () => {
    const target = mkdtempSync(join(tmpdir(), 'gv-public-source-'));
    try {
      for (const relative of [
        'src/atlassian-kit/index.ts',
        'src/content-operations/import-campaign.ts',
        'src/rdd/rdd-core.ts',
        'src/tools/verify-native-design.ts',
        'src/alexandria/documentation-scope.ts',
        'src/atlassian/reports/ott-confluence/area-coverage.ts',
      ]) {
        const path = join(target, relative);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, 'private');
      }
      const publicPath = join(target, 'src/tools/public-tool.ts');
      writeFileSync(publicPath, 'export const publicTool = true;');

      removePrivatePublicSources(target);

      assert.throws(() => readFileSync(join(target, 'src/atlassian-kit/index.ts')));
      assert.throws(() => readFileSync(join(target, 'src/content-operations/import-campaign.ts')));
      assert.throws(() => readFileSync(join(target, 'src/rdd/rdd-core.ts')));
      assert.throws(() => readFileSync(join(target, 'src/tools/verify-native-design.ts')));
      for (const relative of [
        'src/alexandria/documentation-scope.ts',
        'src/atlassian/reports/ott-confluence/area-coverage.ts',
      ]) {
        assert.throws(() => readFileSync(join(target, relative)));
        assert.equal(isExcludedPath(relative), true, 'installer must enforce the same boundary');
        assert.equal(isExcludedPath(relative.replaceAll('/', '\\')), true);
      }
      assert.equal(isExcludedPath('src/alexandria/public-tool.ts'), false);
      assert.ok(readFileSync(publicPath, 'utf8').includes('publicTool'));
    } finally {
      rmSync(target, { recursive: true, force: true });
    }
  });
});
