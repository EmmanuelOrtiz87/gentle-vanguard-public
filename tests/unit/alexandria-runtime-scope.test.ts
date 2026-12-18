import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  allowedDocumentationAreas,
  assertAreaGeneration,
  canonicalDocumentationArea,
  DIGITAL_ROOT_ID,
} from '../../src/alexandria/documentation-scope.js';
import {
  parsePlan,
  publishPage,
  preflightDocumentation,
} from '../../scripts/khorall/publish-governed.js';
import type { CensorClient, PlanPage, Writer } from '../../scripts/khorall/publish-governed.js';

const documentation = {
  kind: 'area' as const,
  system: 'Buyflow',
  area: 'Payment Engine',
  sourceIds: ['42'],
};
const pages: Record<string, object> = {
  '11': { id: '11', parentId: DIGITAL_ROOT_ID, title: '[OTT] - Buyflow' },
  '12': { id: '12', parentId: '11', title: 'Payment Engine — Buyflow Digital' },
  '13': { id: '13', parentId: '11', title: 'Payment — historical', status: 'archived' },
  '21': { id: '21', parentId: DIGITAL_ROOT_ID, title: '[DTV] - Kuiper — System documentation' },
  '22': { id: '22', parentId: '21', title: 'Backend — Kuiper Digital' },
};

test('migration picker exposes only canonical area names accepted by the runtime', () => {
  assert.ok(allowedDocumentationAreas.length > 0);
  for (const area of allowedDocumentationAreas) {
    assert.equal(assertAreaGeneration({ ...documentation, area }).area, area);
  }
});

test('scope normalizes Payment Engine but never aliases Backend and BSS globally', () => {
  assert.equal(assertAreaGeneration(documentation).area, 'Payment');
  assert.equal(canonicalDocumentationArea('backend'), 'Backend');
  assert.equal(canonicalDocumentationArea('BSS'), 'BSS');
  for (const area of ['QA', 'Business', 'Toolbox', 'PNL', 'Themis', ''])
    assert.throws(() => assertAreaGeneration({ ...documentation, area }), /outside/);
  assert.throws(() => assertAreaGeneration({ ...documentation, sourceIds: [] }), /source/);
  assert.throws(
    () => assertAreaGeneration({ ...documentation, kind: 'system-overview' }),
    /overview/,
  );
});

async function publish(entry: PlanPage, reason: RegExp) {
  const writes: string[] = [];
  const client = {
    async request(path: string) {
      return pages[path.split('/').at(-1)!];
    },
    async fetchPageAttachments() {
      throw new Error('Attachment stage must not be reached');
    },
  } as unknown as CensorClient;
  const writer = {
    async request(path: string) {
      writes.push(path);
      return new Response('{}');
    },
  } as unknown as Writer;
  await assert.rejects(
    () =>
      publishPage({
        entry,
        planDir: '.',
        client,
        writer,
        state: { pages: {} },
        apply: true,
        strict: true,
      }),
    reason,
  );
  assert.deepEqual(writes, [], 'no page or attachment writes after refusal');
}

test('manual Digital update without context is refused before any write', async () => {
  await publish({ id: '12', body: '<p>x</p>' }, /requires documentation context/);
});

test('a new Alexandria fiche cannot fall back to the space root when its parent is missing or unverifiable', async () => {
  const entry = {
    create: true,
    spaceId: '1',
    title: 'Payment — Buyflow Digital',
    body: '<p>Payment</p>',
    documentation,
  };
  await publish(entry, /must be located under Digital/);
  await publish({ ...entry, parentId: '999' }, /Cannot verify ancestry/);
});

test('Digital creation rejects excluded areas, wrong depth and a misleading area title', async () => {
  await publish(
    {
      parentId: '11',
      spaceId: '1',
      title: 'QA — Buyflow Digital',
      body: 'x',
      documentation: { ...documentation, area: 'QA' },
    },
    /outside/,
  );
  await publish(
    {
      parentId: DIGITAL_ROOT_ID,
      spaceId: '1',
      title: 'Payment — Buyflow Digital',
      body: 'x',
      documentation,
    },
    /requires system-overview/,
  );
  await publish(
    { parentId: '11', spaceId: '1', title: 'QA — Buyflow Digital', body: 'x', documentation },
    /title/,
  );
  await publish(
    { parentId: '12', spaceId: '1', title: 'Payment — nested', body: 'x', documentation },
    /direct children/,
  );
});

test('archived pages and renaming existing Digital fiches are refused before any write', async () => {
  await publish({ id: '13', body: 'x', documentation }, /Archived/);
  await publish({ id: '12', title: 'Payment — renamed', body: 'x', documentation }, /Renaming/);
});

test('context cannot claim Buyflow while publishing under Kuiper, including manual plans', async () => {
  await publish(
    { id: '22', body: 'x', documentation: { ...documentation, area: 'Backend' } },
    /system differs/,
  );
  await publish(
    { parentId: '21', title: 'Payment — Kuiper Digital', body: 'x', documentation },
    /system differs/,
  );
});

test('allowed area, system overview and catalog pass real ancestry checks', async () => {
  const client = {
    async request(path: string) {
      return pages[path.split('/').at(-1)!];
    },
  } as unknown as CensorClient;
  await preflightDocumentation(client, { id: '12', documentation });
  await preflightDocumentation(client, {
    id: '22',
    documentation: { ...documentation, system: 'Kuiper', area: 'Backend' },
  });
  await preflightDocumentation(client, {
    parentId: '11',
    title: 'Payment — Buyflow Digital',
    documentation,
  });
  await preflightDocumentation(client, {
    id: '11',
    documentation: { kind: 'system-overview', system: 'Buyflow', sourceIds: ['42'] },
  });
  await preflightDocumentation(client, { id: DIGITAL_ROOT_ID, documentation: { kind: 'catalog' } });
});

test('Censor refuses generation before examining sections; generic non-Alexandria migrations remain available', async () => {
  const { migrateToStandard } = await import(
    new URL('../../apps/censor/public/migrate.js', import.meta.url).href
  );
  const standard = {
    id: 'A',
    get sections() {
      throw new Error('generator reached');
    },
  };
  assert.throws(
    () =>
      migrateToStandard([], standard, {
        destinationDomain: 'digital',
        documentation: { ...documentation, area: 'QA' },
      }),
    /outside/,
  );
  assert.throws(() => migrateToStandard([], standard, { destinationDomain: 'digital' }), /context/);
  assert.throws(() => migrateToStandard([], standard, {}), /generator reached/);
});

test('parsed plans preserve canonical document context instead of stripping the guard input', () => {
  const parsed = parsePlan({ pages: [{ id: '12', body: 'x', documentation }] });
  assert.equal(parsed.pages[0].documentation?.area, 'Payment');
  assert.throws(() =>
    parsePlan({
      pages: [{ id: '12', body: 'x', documentation: { ...documentation, area: 'QA' } }],
    }),
  );
});
