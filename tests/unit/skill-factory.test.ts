import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { buildSkillDocuments } from '../../src/skills/skill-factory.js';

test('empty trigger entries fall back to the readable skill name', () => {
  const doc = buildSkillDocuments('invoice-summary-skill', 'Summarize an invoice.', ' , ');
  assert.deepEqual(doc.phrases, ['invoice summary']);
  assert.match(doc.skillContent, /^## Usage\n\nSummarize an invoice\./m);
  assert.match(doc.detailContent, /invoice summary/);
});

test('MCP resolves the generated guide, triggers and example without registration', async () => {
  const base = mkdtempSync(join(tmpdir(), 'gv-factory-'));
  const name = 'invoice-summary';
  const client = new Client({ name: 'factory-test', version: '1' });
  try {
    const { skillContent, detailContent } = buildSkillDocuments(
      name,
      'Summarize an invoice.\nCheck the totals.',
      ' factura local, ,invoice total ',
    );
    const dir = join(base, 'skills', name);
    mkdirSync(join(dir, 'references'), { recursive: true });
    writeFileSync(join(dir, 'SKILL.md'), skillContent);
    writeFileSync(join(dir, 'references', 'detail.md'), detailContent);
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: ['--import', 'tsx', resolve('scripts/mcp/skill-server.ts')],
        env: { GENTLE_VANGUARD_BASE_DIR: base },
        stderr: 'ignore',
      }),
    );
    const read = async (tool: string) => {
      const result = await client.callTool({ name: tool, arguments: { name } });
      assert.ok(!result.isError);
      return JSON.stringify(result.content);
    };
    const validation = await read('validate_skill');
    assert.match(validation, /Status\*\*: Valid/);
    assert.doesNotMatch(validation, /Warnings/);
    const guide = await read('get_skill');
    assert.match(guide, /Triggers\*\*: factura local, invoice total/);
    assert.match(guide, /Routing check/);
  } finally {
    try {
      await client.close();
    } finally {
      rmSync(base, { recursive: true, force: true, maxRetries: 3 });
    }
  }
});
