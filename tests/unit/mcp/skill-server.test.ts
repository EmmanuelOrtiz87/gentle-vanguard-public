import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

describe('MCP Skill Server', () => {
  const client = new Client({ name: 'gv-fixture', version: '1' }, { capabilities: {} });
  const name = 'fixture-guide';
  const content =
    '---\nname: declared-guide\ndescription: >-\n  Fixture only para preparar\n  una reunión mensual de operación.\ntriggers: [abc, organizar talleres abiertos, where is storage mounted, revisar entregas locales]\naliases: [monthly routine, context budget]\nmetadata:\n  source: fixture-origin\n---\n## Usage\nExample only';
  let root: string;

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), 'gv-skill-server-'));
    const browser = join(root, 'skills', 'sample-cli');
    mkdirSync(browser, { recursive: true });
    writeFileSync(
      join(browser, 'SKILL.md'),
      '---\nname: sample-cli\ndescription: Automate browser tasks. Review code quality. Track token costs. Debug errors.\ntriggers:\n  - check before uploading\n  - buscar antes de cerrar\n  - where is storage located\n  - qrx\n  - revisar entregas\n  - abc\n---\n## Usage',
    );
    const guide = join(root, 'skills', name);
    mkdirSync(join(guide, 'references'), { recursive: true });
    writeFileSync(join(guide, 'SKILL.md'), content);
    writeFileSync(join(guide, 'references', 'detail.md'), 'quartz-fixture code quality review');
    writeFileSync(
      join(guide, 'references', 'caso.md'),
      '# Los paquetes llegan mojados\n\nInspeccionar el embalaje y los precintos.',
    );
    mkdirSync(join(root, 'skills', 'other'));
    writeFileSync(join(root, 'skills', 'other', 'SKILL.md'), '# Missing metadata');
    mkdirSync(join(root, 'config'));
    writeFileSync(
      join(root, 'config', 'auto-delegation.json'),
      JSON.stringify({
        skillToAgentProfile: { 'declared-guide': 'QA' },
      }),
    );

    // Isolate catalog, invocation statistics and policy from the operator's workspace.
    await client.connect(transport());
  }, 15000);

  function transport() {
    return new StdioClientTransport({
      command: process.execPath,
      args: [
        '--import',
        'tsx',
        resolve(import.meta.dirname, '../../../scripts/mcp/skill-server.ts'),
      ],
      cwd: resolve(import.meta.dirname, '../../..'),
      env: { GENTLE_VANGUARD_BASE_DIR: root },
      stderr: 'ignore',
    });
  }

  afterAll(async () => {
    await client.close();
    if (root) rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  });

  async function tool(toolName: string, args: Record<string, unknown>) {
    const response = await client.callTool({ name: toolName, arguments: args });
    expect(response.isError).toBeFalsy();
    expect(response.content).toEqual([expect.objectContaining({ type: 'text' })]);
    return (response.content as { text: string }[])[0].text;
  }

  async function prompt(promptName: string, args: Record<string, string>) {
    const response = await client.getPrompt({ name: promptName, arguments: args });
    const block = response.messages[0].content;
    if (block.type !== 'text') throw Error('Expected a text prompt');
    return block.text;
  }

  it('filters by the profile of a declared name and returns the directory identifier', async () => {
    const list = await tool('list_skills', { agent: 'QA' });
    // Both keys for the aliased guide belong to QA, the other two guides do not.
    expect(list).toContain('2 / 4');
    expect(list).toContain('**declared-guide**');
    expect(list).toContain('**fixture-guide**');
    expect(list).not.toContain('**other**');
    expect(list).not.toContain('**sample-cli**');
  });

  it('returns files, description and profile', async () => {
    const details = await tool('get_skill', { name });
    for (const text of ['Fixture only', 'QA', 'SKILL.md', 'detail.md'])
      expect(details).toContain(text);
  });

  it('reads folded descriptions, aliases and plain-language queries without leaking metadata', async () => {
    expect(await tool('search_skills', { query: 'automatizar un navegador' })).toContain(
      '**sample-cli**',
    );
    expect(await tool('search_skills', { query: 'navegador desde la consola' })).toContain(
      '**sample-cli**',
    );
    const details = await tool('get_skill', { name });
    expect(details).toContain('Fixture only para preparar una reunión mensual de operación.');
    expect(details).not.toContain('fixture-origin');
    expect(await tool('search_skills', { query: 'presupuesto de contexto' })).toContain(name);
    for (const query of [
      'operacion mensual',
      'monthly routine',
      'reunion de operacion',
      'fixture guide',
    ]) {
      expect(await tool('search_skills', { query })).toContain('**fixture-guide**');
    }
    expect(await tool('list_skills', { search: 'operacion mensual', agent: 'QA' })).toContain(name);
    expect(await tool('list_skills', { search: 'operacion mensual', agent: 'DEV' })).not.toContain(
      name,
    );
    expect(await tool('search_skills', { query: 'operacion astronomia arqueologia' })).toContain(
      'No skills found',
    );
    expect(await tool('search_skills', { query: 'fixture-origin' })).toContain('No skills found');
    expect(await tool('search_skills', { query: 'sample astronomy geology' })).toContain(
      '**sample-cli**',
    );
    expect(await tool('search_skills', { query: 'browser astronomy geology' })).toContain(
      'No skills found',
    );
    expect(
      await tool('search_skills', { query: 'automatizar navegador astronomia geologia ciencias' }),
    ).toContain('**sample-cli**');
    expect(await tool('search_skills', { query: 'sample-cli' })).not.toContain('**fixture-guide**');
  });

  it('ranks primary terms above a dependency mentioned only in a reference', async () => {
    const result = await tool('search_skills', { query: 'calidad del código para integrar' });
    expect(result).toContain('**fixture-guide**');
    expect(result.match(/^- \*\*(.+?)\*\*/m)?.[1]).toBe('sample-cli');
  });

  it('matches bilingual technical concepts without expanding single identifiers or fragments', async () => {
    for (const query of ['calidad del código', 'costos de tokens', 'depurar errores']) {
      expect(await tool('search_skills', { query })).toContain('**sample-cli**');
    }
    for (const query of ['calidad-codigo', 'costosos tokenizados', 'depuradores erróneos']) {
      expect(await tool('search_skills', { query })).toContain('No skills found');
    }
  });

  it('prefers a unique declared phrase over scattered partial matches', async () => {
    const result = await tool('search_skills', {
      query: 'Revisar entregas para la reunión mensual de operación',
    });
    expect(result).toContain('**fixture-guide**');
    expect(result.match(/^- \*\*(.+?)\*\*/m)?.[1]).toBe('sample-cli');
    const literal = await tool('search_skills', { query: 'reunión mensual de operación' });
    expect(literal).not.toContain('**sample-cli**');
  });

  it('recognizes distinctive declared abbreviations and phrases without matching fragments', async () => {
    for (const query of [
      'Usar QRX hoy mismo',
      'Necesito revisar entregas durante febrero con invitados',
    ]) {
      expect(await tool('search_skills', { query })).toContain('**sample-cli**');
    }
    for (const query of [
      'Usar ABC hoy mismo',
      'Usar QRTX hoy mismo',
      'Usar QRXextra hoy mismo',
      'Usar qrx hoy mismo',
    ]) {
      expect(await tool('search_skills', { query })).toContain('No skills found');
    }
  });

  it('searches reference text and reports an empty result', async () => {
    expect(await tool('search_skills', { query: 'quartz-fixture' })).toContain(name);
    expect(await tool('search_skills', { query: 'no-such-word' })).toContain('No skills found');
  });

  it('finds example situations without replacing the guide or matching one incidental word', async () => {
    for (const query of ['Los paquetes llegan mojados', 'recibimos paquetes con precintos rotos']) {
      expect(await tool('search_skills', { query })).toContain('**fixture-guide**');
    }
    expect(await tool('get_skill', { name })).toContain('quartz-fixture');
    expect(await tool('get_skill', { name })).not.toContain('mojados');
    expect(await tool('search_skills', { query: 'paquetes con planeta rojo' })).toContain(
      'No skills found',
    );
    expect(await tool('list_skills', { search: 'paquetes mojados' })).not.toContain(name);
  });

  it('suggests a uniquely started trigger, including an omitted linking verb', async () => {
    for (const query of ['orientación para organizar talleres', 'ayuda sobre where storage']) {
      expect(await tool('search_skills', { query })).toContain('**fixture-guide**');
    }
    for (const query of [
      'ayuda sobre where storage astronomy',
      'ayuda sobre where stor',
      'busco guía para organizar',
    ]) {
      expect(await tool('search_skills', { query })).toContain('No skills found');
    }
    const complete = await tool('search_skills', { query: 'necesito revisar entregas' });
    expect(complete.match(/^- \*\*(.+?)\*\*/m)?.[1]).toBe('sample-cli');
  });

  it('only completes distinctive prefixes and keeps stronger evidence first', async () => {
    const start = 'usuario necesita indicaciones adicionales sobre';
    expect(await tool('search_skills', { query: start + ' buscar antes' })).toContain(
      '**sample-cli**',
    );
    expect(await tool('search_skills', { query: start + ' where storage' })).toContain(
      'No skills found',
    );
    const strong = await tool('search_skills', {
      query: 'preparar reunion mensual operacion buscar antes',
    });
    expect(strong.match(/^- \*\*(.+?)\*\*/m)?.[1]).toBe('fixture-guide');
  });

  it('distinguishes a document without frontmatter', async () => {
    expect(await tool('validate_skill', { name })).toContain('**Status**: Valid');
    expect(await tool('validate_skill', { name: 'other' })).toContain('Missing YAML frontmatter');
  });

  it('returns the document for a skill without a command', async () => {
    expect(await tool('execute_skill', { name, params: { format: 'text' } })).toBe(content);
  });

  it('provides a usage guide for the selected skill', async () => {
    expect(await prompt('skill_usage_guide', { skillName: name })).toContain(
      'Skill Usage Guide: ' + name,
    );
  });

  it('provides a development guide with validation instructions', async () => {
    expect(await prompt('skill_development_guide', {})).toContain('validate_skill');
  });

  it('recommends QA for a testing task', async () => {
    expect(await prompt('agent_selection_guide', { task: 'test quality' })).toContain('**QA**');
  });

  it('counts only resolved reads and never persists an arbitrary client name', async () => {
    const dir = join(root, '.atl');
    const rows = () =>
      readdirSync(dir)
        .filter((file) => file.startsWith('skill-reads-'))
        .flatMap((file) => readFileSync(join(dir, file), 'utf8').trim().split('\n'));
    const before = rows().length;
    await tool('list_skills', {});
    await client.callTool({ name: 'get_skill', arguments: { name: 'missing' } });
    expect(rows()).toHaveLength(before);
    await tool('get_skill', { name });
    expect(rows()).toHaveLength(before + 1);
    expect(JSON.parse(rows().at(-1)!)).toEqual({
      day: expect.stringMatching(/^\d{4}-\d\d-\d\d$/),
      host: 'unknown',
      skill: name,
    });
  });

  it.each(['codex', 'opencode', 'copilot', 'antigravity', 'minimax'])(
    'attributes a resolved read to the declared MCP client %s',
    async (host) => {
      const reader = new Client({ name: host, version: '1' }, { capabilities: {} });
      try {
        await reader.connect(transport());
        const response = await reader.callTool({ name: 'get_skill', arguments: { name } });
        expect(response.isError).toBeFalsy();
        const dir = join(root, '.atl');
        const entries = readdirSync(dir)
          .filter((file) => file.startsWith('skill-reads-'))
          .flatMap((file) => readFileSync(join(dir, file), 'utf8').trim().split('\n'))
          .map((line) => JSON.parse(line));
        expect(entries.filter((entry) => entry.host === host && entry.skill === name)).toHaveLength(
          1,
        );
      } finally {
        await reader.close();
      }
    },
    15000,
  );

  it('rejects a missing document', async () => {
    const result = await client.callTool({ name: 'get_skill', arguments: { name: 'missing' } });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain('not found');
  });

  it('rejects missing required arguments at the server boundary', async () => {
    const result = await client.callTool({ name: 'get_skill', arguments: {} });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain('name');
  });
});
