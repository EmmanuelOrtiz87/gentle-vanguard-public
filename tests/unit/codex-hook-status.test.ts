import test from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import {
  inspectHooks,
  inspectProjectHooks,
  markerStatus,
} from '../../src/integrations/codex-hook-status.ts';
import { readJsonOrThrow } from '../../src/core/json-io.ts';

const fixture = [
  'sessionStart',
  'sessionStart',
  'sessionEnd',
  'preToolUse',
  'subagentStop',
  'userPromptSubmit',
].map((eventName, i) => ({
  eventName,
  matcher: ['startup|resume|clear', 'compact'][i] ?? null,
  enabled: true,
  pluginId: 'engram@engram',
  trustStatus: 'trusted',
}));

const file = resolve('.codex/hooks.json');
const config = readJsonOrThrow<{
  hooks: Record<
    string,
    { matcher?: string; hooks: { command_windows: string; command: string; timeout: number }[] }[]
  >;
}>(file);
const project = Object.entries(config.hooks).flatMap(([name, groups]) =>
  groups.flatMap((group) =>
    group.hooks.map((h) => ({
      eventName: name[0].toLowerCase() + name.slice(1),
      source: 'project',
      pluginId: null,
      sourcePath: file,
      handlerType: 'command',
      enabled: true,
      trustStatus: 'trusted',
      async: false,
      timeoutSec: h.timeout,
      matcher: group.matcher ?? null,
      command: h.command_windows,
    })),
  ),
);
test('project contract independently matches the three configured commands on both platforms', () => {
  const mixed = [...fixture, ...project];
  assert.equal(inspectProjectHooks(mixed, file, true).trusted, true);
  const portable = project.map((row, i) => ({
    ...row,
    command: Object.values(config.hooks)[i][0].hooks[0].command,
  }));
  assert.equal(inspectProjectHooks(portable, file, false).trusted, true);
  const live = [...fixture, ...project.map((row) => ({ ...row, trustStatus: 'untrusted' }))];
  assert.equal(inspectHooks(live).trusted, true);
  const report = inspectProjectHooks(live, file, true);
  assert.equal(report.recognized, true);
  assert.equal(report.trusted, false);
  assert.equal(report.entries.length, 3);
});
test('project status rejects ambiguity, substitutions and failed hooks without disclosing input', () => {
  for (const patch of [
    { command: 'private' },
    { sourcePath: 'private' },
    { source: 'user' },
    { pluginId: 'other' },
    { matcher: 'private' },
    { eventName: 'private' },
    { timeoutSec: 6 },
    { async: true },
    { handlerType: 'other' },
    { enabled: false },
    { error: 'private' },
    { trustStatus: 'private' },
  ]) {
    const report = inspectProjectHooks(
      [{ ...project[0], ...patch }, ...project.slice(1)],
      file,
      true,
    );
    assert.equal(report.trusted, false, JSON.stringify(patch));
    assert.doesNotMatch(JSON.stringify(report), /private|hooks\.json|powershell/i);
  }
  for (const rows of [
    [],
    project.slice(1),
    [...project, project[0]],
    [project[0], project[0], project[2]],
  ])
    assert.equal(inspectProjectHooks(rows, file, true).trusted, false);
});
test('trust requires the six enabled Engram hooks including real startup', () => {
  assert.equal(
    inspectHooks([...fixture, { ...fixture[0], pluginId: null, trustStatus: 'untrusted' }]).trusted,
    true,
  );
  for (const patch of [
    { trustStatus: 'modified' },
    { enabled: false },
    { matcher: 'compact' },
    { pluginId: null },
    { error: 'broken' },
  ]) {
    assert.equal(inspectHooks([{ ...fixture[0], ...patch }, ...fixture.slice(1)]).trusted, false);
  }
  assert.equal(inspectHooks([]).trusted, false);
});
test('Windows prompt hook reads only the first line, with an existing executable', () => {
  const prefix = '# engram-windows-hook-command-v1: ';
  const line = prefix + JSON.stringify(resolve('engram.exe'));
  assert.equal(
    markerStatus(line, () => true),
    'present',
  );
  assert.equal(
    markerStatus('setting=1\r\n' + line, () => true),
    'not-first-line',
  );
  assert.equal(
    markerStatus(line, () => false),
    'invalid',
  );
  assert.equal(markerStatus(prefix + '{'), 'invalid');
  assert.equal(markerStatus(''), 'missing');
});
