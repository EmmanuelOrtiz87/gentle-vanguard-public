/** Compare two separately extracted installer trees. No installer code is loaded. */
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { join, relative, isAbsolute, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  isExcludedPath,
  isPublicConfigOutput,
  isPublicDocumentation,
} from '../installer/payload.js';

const required = ['package.json', 'VERSION', 'bootstrap.cmd', 'repair.cmd', 'pnpm-lock.yaml'];
const plugins = ['modern-wizard.bmp', 'nsDialogs.dll', 'nsExec.dll', 'System.dll'].map(
  (name) => '$PLUGINSDIR/' + name,
);
function inventory(root: string) {
  const map = new Map<string, string>();
  function visit(key: string) {
    const file = join(root, key);
    const st = lstatSync(file);
    if (st.isDirectory()) {
      for (const name of readdirSync(file).sort()) visit(key ? key + '/' + name : name);
    } else if (st.isFile()) {
      map.set(key, createHash('sha256').update(readFileSync(file)).digest('hex'));
    } else throw Error('Unsupported entry in extraction');
  }
  visit('');
  for (const file of [...required, ...plugins])
    if (!map.has(file)) throw Error('Incomplete extraction: ' + file);
  return map;
}
function nested(a: string, b: string) {
  const path = relative(realpathSync(a), realpathSync(b));
  return !isAbsolute(path) && path !== '..' && !path.startsWith('..' + sep);
}
export function compareInstallerTrees(reference: string, candidate: string) {
  if (nested(reference, candidate) || nested(candidate, reference))
    throw Error('Use independent extractions');
  const a = inventory(reference),
    b = inventory(candidate);
  const names = [...new Set([...a.keys(), ...b.keys()])].sort();
  const payload = names.filter((p) => !plugins.includes(p));
  const changed = (p: string) => a.get(p) !== b.get(p);
  const differences = payload.filter(changed);
  const resourceDifferences = plugins.filter(changed);
  const excluded = [...b.keys()].filter(
    (p) =>
      isExcludedPath(p) ||
      (/^config\//i.test(p) && !isPublicConfigOutput(p)) ||
      (/^docs\//i.test(p) && !isPublicDocumentation(p)) ||
      (/^\$PLUGINSDIR\//i.test(p) && !plugins.includes(p)),
  );
  const marketing = [...b.keys()].filter((p) => /^docs\/marketing\//i.test(p));
  return {
    payload: { matches: payload.length - differences.length, differences },
    resources: {
      matches: plugins.length - resourceDifferences.length,
      differences: resourceDifferences,
    },
    integrity: differences.length || resourceDifferences.length ? 'different' : 'equal',
    policy: {
      status: excluded.length ? 'excluded' : marketing.length ? 'review' : 'no-path-findings',
      excluded,
      marketingCount: marketing.length,
    },
    provenance: 'not-established',
  };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv.length !== 4)
      throw Error('Expected two extracted directories: reference and candidate');
    const report = compareInstallerTrees(process.argv[2], process.argv[3]);
    console.log(JSON.stringify(report));
    if (report.integrity !== 'equal' || report.policy.status !== 'no-path-findings')
      process.exitCode = 1;
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Comparison failed');
    process.exitCode = 2;
  }
}
