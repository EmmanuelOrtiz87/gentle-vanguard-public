import { lstatSync, mkdirSync, realpathSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { CRITICAL_SKILLS } from './skill-sync.js';

// Shared by several hosts. Never replace an existing entry or write through a link.
export function workspaceSkills(root: string, apply = false) {
  const base = realpathSync(root);
  const parent = join(base, '.agents');
  const target = join(parent, 'skills');
  for (const path of [parent, target]) {
    const entry = lstatSync(path, { throwIfNoEntry: false });
    if (entry && !entry.isDirectory()) throw Error('Invalid workspace directory: ' + path);
  }
  const pending = [];
  for (const skill of CRITICAL_SKILLS) {
    const source = join(base, skill.root === 'stack' ? 'skills' : '.opencode/skills', skill.dir);
    const file = join(source, 'SKILL.md');
    if (realpathSync(file) !== file || !lstatSync(file).isFile()) {
      throw Error('Invalid canonical skill: ' + file);
    }
    const dest = join(target, skill.dir);
    const existing = lstatSync(dest, { throwIfNoEntry: false });
    if (!existing) pending.push({ source, dest });
    else if (!existing.isSymbolicLink() || realpathSync(dest) !== source) {
      throw Error('Workspace skill conflict: ' + dest);
    }
  }
  if (apply && pending.length) {
    mkdirSync(target, { recursive: true });
    for (const { source, dest } of pending) {
      symlinkSync(source, dest, process.platform === 'win32' ? 'junction' : 'dir');
    }
  }
  return pending.map(({ dest }) => dest);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const apply = process.argv.includes('--apply');
  const paths = workspaceSkills(process.cwd(), apply);
  console.log(JSON.stringify({ apply, total: CRITICAL_SKILLS.length, paths }, null, 2));
}
