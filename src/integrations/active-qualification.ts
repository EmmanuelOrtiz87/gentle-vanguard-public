import { fileURLToPath } from 'node:url';
import { runNpxTsxSync, type RunSyncResult } from '../core/run-command.js';
import { requireLocalOllama } from '../ml/local-probe-policy.js';
import { model } from './opencode-lab-adapter.js';

export const activeClients = new Set(['OpenCode', 'Codex', 'MiniMax Code', 'GitHub Copilot']);
export function activeId(args: string[]) {
  const flag = '--verify-active';
  if (!args.some((a) => a.startsWith(flag))) return;
  const i = args.indexOf(flag);
  if (
    i < 0 ||
    args.length !== 3 ||
    !args.includes('--observe') ||
    !/^[1-9]\d{0,12}$/.test(args[i + 1] ?? '')
  )
    throw Error('Use --observe --verify-active <GV-LAB-8 id> alone');
  return Number(args[i + 1]);
}

export function labResult(child: RunSyncResult, id: number, bundled: boolean) {
  const surface = bundled ? 'opencode-desktop-cli-assisted' : 'opencode-cli-assisted';
  const fail = (reason: string) => ({ surface, model, verified: false, reason });
  if (child.error || child.signal) return fail('interrupted');
  if (child.status !== 0) {
    // Only classify known diagnostics. Never retain child output or marker values.
    const detail =
      /Error: No validated pair translated: (no-request|request-rejected|provider-error|unsupported-completion|missing-tool-context|empty-output|wrong-line-count|pair-mismatch)\b/.exec(
        child.stderr,
      );
    if (detail) return fail(detail[1]);
    if (/Error: No validated pair translated/.test(child.stderr))
      return fail('pair-not-translated');
    if (/Error: Marker mismatch/.test(child.stderr)) return fail('marker-mismatch');
    if (
      /Error: (Invalid tool evidence|Incomplete evidence|Inconsistent session|Unexpected text|Unexpected event)/.test(
        child.stderr,
      )
    )
      return fail('invalid-events');
    return fail('process');
  }
  let data;
  try {
    data = JSON.parse(child.stdout);
  } catch {
    return fail('invalid-json');
  }
  if (
    data?.id !== id ||
    data.scope !== surface ||
    data.model !== model ||
    typeof data.session !== 'string' ||
    !/^ses_[a-z0-9]+$/i.test(data.session) ||
    !(bundled ? ['v2', 'v2-current'] : ['v1']).includes(data.protocol) ||
    data.skill !== true ||
    data.mcp !== true
  )
    return fail('incomplete-evidence');
  return { surface, verified: true, model, protocol: data.protocol, skill: true, mcp: true };
}

export async function verifySurfaces(
  id: number,
  run = runNpxTsxSync,
  preflight = requireLocalOllama,
) {
  const results = [];
  for (const bundled of [false, true]) {
    try {
      await preflight(model);
    } catch {
      results.push({
        surface: bundled ? 'opencode-desktop-cli-assisted' : 'opencode-cli-assisted',
        model,
        verified: false,
        reason: 'local-model-unavailable',
      });
      continue;
    }
    const child = run(
      fileURLToPath(new URL('./opencode-lab.ts', import.meta.url)),
      [String(id), ...(bundled ? ['--desktop-cli'] : [])],
      { timeout: 190000, maxBuffer: 1024 * 1024 },
    );
    results.push(labResult(child, id, bundled));
  }
  return {
    id,
    results,
    allLabChecksPassed: results.every((row) => row.verified),
    desktop: 'not-tested',
  };
}
