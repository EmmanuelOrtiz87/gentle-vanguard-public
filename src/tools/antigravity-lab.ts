/** Offline fixture for the documented Gemini provider. Does not establish OS isolation.
 * https://antigravity.google/docs/install/
 */
import { lstatSync, readdirSync, realpathSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { profileEnv } from './session-pairs.js';

/** The caller supplies a newly created private directory outside the workspace.
 * Never use these settings with an existing profile or a real key.
 */
export function antigravityFixture(home: string, parent: NodeJS.ProcessEnv, workspace: string) {
  const local = parent.LOCALAPPDATA;
  if (
    !local ||
    !isAbsolute(local) ||
    !isAbsolute(home) ||
    !isAbsolute(workspace) ||
    [local, home, workspace].some((p) => /^[/\\]{2}/.test(p)) ||
    !/^gv-agy-[a-zA-Z0-9]{6}$/.test(relative(join(local, 'GentleVanguard'), home)) ||
    !lstatSync(home).isDirectory() ||
    readdirSync(home).length !== 0
  )
    throw Error('Expected a fresh Antigravity lab directory');
  const actual = realpathSync(home);
  const repo = realpathSync(workspace);
  const delta = relative(repo, actual);
  if (
    relative(resolve(home), actual) !== '' ||
    (!delta.startsWith('..' + sep) && !isAbsolute(delta))
  )
    throw Error('Unexpected lab location');
  const env = profileEnv(actual, parent, 'antigravity');
  // run() merges the parent environment. Keep explicit undefined entries to mask it.
  Object.assign(env, {
    XDG_CONFIG_HOME: actual,
    XDG_DATA_HOME: actual,
    XDG_CACHE_HOME: actual,
    XDG_STATE_HOME: actual,
    GEMINI_API_KEY: 'gv-invalid-local-fixture',
    GOOGLE_GEMINI_BASE_URL: 'http://127.0.0.1:1',
  });
  return {
    env,
    settingsPath: join(actual, '.gemini', 'antigravity-cli', 'settings.json'),
    settings: { modelProvider: 'gemini' } as const,
  };
}
