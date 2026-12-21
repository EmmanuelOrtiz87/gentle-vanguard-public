import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import test from 'node:test';
import {
  runUpstreamWatch,
  sourceSig,
  releaseContent,
  registerDaily,
  notifyDesktop,
} from '../../src/ops/upstream-watch.js';

test('failed alert delivery retains the old signature and retries until acknowledged', async () => {
  const root = mkdtempSync(join(tmpdir(), 'gv-upstream-delivery-'));
  mkdirSync(join(root, 'config'));
  mkdirSync(join(root, '.runtime/upstream-watch'), { recursive: true });
  writeFileSync(
    join(root, 'config/upstream-watch.json'),
    JSON.stringify({
      version: 1,
      sources: [{ id: 'fixture', label: 'fixture', urls: ['https://fixture.invalid/source'] }],
    }),
  );
  const state = join(root, '.runtime/upstream-watch/state.json');
  writeFileSync(
    state,
    JSON.stringify({
      version: 1,
      checkedAt: '',
      sources: [{ id: 'fixture', sig: sourceSig(['old']), changedAt: '' }],
    }),
  );
  let deliveries = 0;
  let accepted = false;
  const deps = {
    root,
    fetch: (async () => new Response('new')) as typeof fetch,
    deliver: () => {
      deliveries++;
      return { ok: accepted, detail: accepted ? 'BL-fixture' : 'temporarily unavailable' };
    },
  };
  await runUpstreamWatch(['--quiet'], deps);
  assert.equal(JSON.parse(readFileSync(state, 'utf8')).sources[0].sig, sourceSig(['old']));
  accepted = true;
  await runUpstreamWatch(['--quiet'], deps);
  assert.equal(JSON.parse(readFileSync(state, 'utf8')).sources[0].sig, sourceSig(['new']));
  await runUpstreamWatch(['--quiet'], deps);
  assert.equal(deliveries, 2);
});
test('release signatures ignore download counters and preserve version and release notes', () => {
  const release = {
    tag_name: 'v4.2.0',
    target_commitish: 'main',
    published_at: '2026-10-15',
    body: 'notes',
    html_url: 'https://github.com/example/release',
    assets: [{ download_count: 1 }],
  };
  assert.equal(
    releaseContent(JSON.stringify(release)),
    releaseContent(JSON.stringify({ ...release, assets: [{ download_count: 99 }] })),
  );
  assert.notEqual(
    releaseContent(JSON.stringify(release)),
    releaseContent(JSON.stringify({ ...release, tag_name: 'v4.3.0' })),
  );
  assert.throws(() => releaseContent('{}'));
});

for (const sourceId of [
  'rsc-harness-published-release',
  'gentle-shell-published-release',
  'gentle-ai-published-release',
  'engram-release',
  'chatwoot-published-release',
  'voicebox-published-release',
  'macro-deck-published-release',
]) {
  test(`configured ${sourceId} ignores downloads but alerts on a new release or corrected notes`, async () => {
    const config = JSON.parse(
      readFileSync(new URL('../../config/upstream-watch.json', import.meta.url), 'utf8'),
    );
    const source = config.sources.find((item: { id: string }) => item.id === sourceId);
    assert.ok(source, `${sourceId} must be watched independently of main`);
    const root = mkdtempSync(join(tmpdir(), 'gv-rsc-release-'));
    mkdirSync(join(root, 'config'));
    writeFileSync(
      join(root, 'config/upstream-watch.json'),
      JSON.stringify({ version: 1, sources: [source] }),
    );
    let release = {
      tag_name: 'v4.2.4',
      target_commitish: 'main',
      published_at: '2026-12-08',
      html_url: 'https://github.com/ericrisco/rsc-harness/releases/tag/v4.2.4',
      body: 'PowerShell fixes',
      assets: [{ download_count: 1 }],
    };
    const alerts: string[] = [];
    const messages: string[] = [];
    const dependencies = {
      root,
      notify: (message: string) => {
        messages.push(message);
        return false;
      },
      fetch: (async () => new Response(JSON.stringify(release))) as typeof fetch,
      deliver: (_id: string, body: string) => {
        alerts.push(body);
        return { ok: true, detail: 'BL-fixture' };
      },
    };
    await runUpstreamWatch(['--quiet', '--notify'], dependencies);
    release.assets[0].download_count = 100;
    await runUpstreamWatch(['--quiet', '--notify'], dependencies);
    assert.equal(alerts.length, 0, 'downloads alone must not ask for absorption');
    release = {
      ...release,
      tag_name: 'v4.2.5',
      html_url: 'https://github.com/ericrisco/rsc-harness/releases/tag/v4.2.5',
    };
    await runUpstreamWatch(['--quiet', '--notify'], dependencies);
    assert.equal(alerts.length, 1, 'a new version must ask for absorption');
    assert.match(alerts[0], /v4\.2\.4 → v4\.2\.5/);
    release.body = 'Corrected release notes';
    await runUpstreamWatch(['--quiet', '--notify'], dependencies);
    assert.equal(alerts.length, 2, 'changed release notes must ask for absorption');
    await runUpstreamWatch(['--quiet', '--notify'], dependencies);
    assert.equal(alerts.length, 2, 'an unchanged release must not alert twice');
    const report = JSON.parse(
      readFileSync(join(root, '.runtime/upstream-watch/last-run.json'), 'utf8'),
    );
    assert.equal(report.drifts, 0);
    assert.equal(report.lastDrift.drifts, 1);
    assert.equal(messages.length, 2);
    assert.match(messages[0], /v4.2.5/);
    assert.match(messages[1], /notas modificadas/);
  });
}

test('daily registration keeps one hidden interactive launcher with a daily fallback', () => {
  const root = mkdtempSync(join(tmpdir(), 'gv-upstream-schedule-'));
  const calls: Array<{ command: string; args: string[] }> = [];
  const fakeRun = (command: string, args: string[] = []) => {
    calls.push({ command, args });
    return {
      status: calls.length === 1 ? 1 : 0,
      stdout: '',
      stderr: '',
      error: null,
      signal: null,
    };
  };
  assert.equal(registerDaily(root, fakeRun), true);
  assert.match(calls[0].args.join(' '), /LogonType Interactive/);
  assert.match(calls[0].args.join(' '), /-Daily -At '08:00'/);
  assert.match(calls[0].args.join(' '), /-StartWhenAvailable/);
  assert.match(calls[1].args.join(' '), /\/SC DAILY \/ST 08:00/);
  for (const call of calls) assert.match(call.args.join(' '), /GV-upstream-weekly-watch/);
  assert.match(calls[1].args.join(' '), /wscript.exe/);
  assert.doesNotMatch(calls[1].args.join(' '), /\/TR.*node.exe/);
});
test('release labels are data, never PowerShell or XML instructions', () => {
  const label = 'v1 "<demo> \' $env:PATH';
  const success = notifyDesktop(label, (_command, args = []) => {
    const script = args.join(' ');
    assert.ok(!script.includes(label));
    assert.ok(script.includes(Buffer.from(label).toString('base64')));
    return { status: 0, stdout: '', stderr: '', signal: null, error: null };
  });
  assert.ok(success);
});
test('a transient timeout is retried, a rate limit is reported without changing the baseline', async () => {
  const root = mkdtempSync(join(tmpdir(), 'gv-upwatch-retry-'));
  mkdirSync(join(root, 'config'));
  writeFileSync(
    join(root, 'config/upstream-watch.json'),
    JSON.stringify({
      version: 1,
      sources: [{ id: 'monitor', label: 'monitor', urls: ['https://example.org'] }],
    }),
  );
  let calls = 0;
  const deps = {
    root,
    fetch: async () => {
      calls++;
      if (calls === 1) throw new Error('timeout');
      return calls === 2 ? new Response('same') : new Response('', { status: 429 });
    },
  };
  await runUpstreamWatch(['--quiet'], deps);
  assert.equal(calls, 2);
  await runUpstreamWatch(['--quiet'], deps);
  assert.equal(calls, 3);
  const read = (name: string) =>
    JSON.parse(readFileSync(join(root, '.runtime/upstream-watch', name), 'utf8'));
  assert.deepEqual(read('last-run.json').failedSources, ['monitor']);
  assert.equal(read('state.json').sources[0].sig, sourceSig(['same']));
});
