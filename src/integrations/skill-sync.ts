import { pathToFileURL } from 'node:url';
import {
  mkdirSync,
  readFileSync,
  writeFileSync,
  existsSync,
  cpSync,
  renameSync,
  unlinkSync,
  realpathSync,
} from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
export const CRITICAL_SKILLS: Array<{ dir: string; root: 'opencode' | 'stack' }> = [
  { dir: 'sdd-lifecycle', root: 'stack' },
  { dir: 'nexus-database', root: 'stack' },
  { dir: 'engram-memory', root: 'stack' },
  { dir: 'karpathy-guidelines', root: 'stack' },
  { dir: 'token-budget-tracking-skill', root: 'stack' },
  // Las siguientes existen en .opencode/skills solo como stubs DEPRECATED
  // ("moved to skills/..."); el contenido real vive en skills/.
  { dir: 'code-review-and-quality', root: 'stack' },
  { dir: 'debugging-and-error-recovery', root: 'stack' },
  { dir: 'test-driven-development', root: 'stack' },
  { dir: 'planning-and-task-breakdown', root: 'stack' },
  { dir: 'context-engineering', root: 'stack' },
  { dir: 'web-research', root: 'stack' },
  { dir: 'diagram-design', root: 'stack' },
  { dir: 'security-and-hardening', root: 'stack' },
  // Fase 1 adopción externa (2026-08-27) — demanda diseño/docs/marketing.
  // Ver docs/reference/SKILL-UPGRADE-SHORTLIST-2026-08.md para el plan completo.
  { dir: 'frontend-design', root: 'stack' },
  { dir: 'doc-coauthoring', root: 'stack' },
  { dir: 'copywriting', root: 'stack' },
  { dir: 'product-marketing', root: 'stack' },
  // Fase 2 & 3 adopción externa (2026-08-27) — decks editables, taste gate, brand GV
  { dir: 'huashu-design', root: 'stack' },
  { dir: 'ui-taste', root: 'stack' },
  { dir: 'brand-guidelines-gv', root: 'stack' },
  // Fase 4 adopción (2026-09-01) — design skills from GitHub + getdesign.md + ui-skills.com
  { dir: 'impeccable', root: 'stack' },
  { dir: 'playwright-cli', root: 'stack' },
  { dir: 'brand-design-systems', root: 'stack' },
  { dir: 'design-engineering', root: 'stack' },
  // Fase 5 (2026-09-08) — autoría de cursos GV Academy (contrato nativo)
  { dir: 'academy-course-authoring', root: 'stack' },
  // Fase 6 (2026-09-26) — triage sistémico (upstream gentle-ai, Apache-2.0).
  { dir: 'systemic-issue-triage', root: 'stack' },
  // Fase 7 (2026-10-03) — short-form video generation (gv-shorts-core + content-cms shorts/).
  { dir: 'gv-shorts-skill', root: 'stack' },
  { dir: 'gv-social-studio', root: 'stack' },
  // Fase 8 (2026-11-18) — documentación comercial de clientes; vivía solo en
  // mirrors de host, ahora es canónica en skills/ y se sincroniza.
  { dir: 'documentacion-comercial-clientes', root: 'stack' },
];
export const SKILL_TARGETS: Record<string, string> = {
  opencode: join(process.cwd(), '.opencode', 'skills'),
  codex: join(homedir(), '.codex', 'skills'),
  minimax: join(homedir(), '.minimax', 'agents', 'mavis', 'skills'),
  copilot: join(process.cwd(), '.github', 'skills'),
  antigravity: join(process.cwd(), '.antigravity', 'skills'),
};

export function copySkillTree(source: string, target: string): void {
  mkdirSync(target, { recursive: true });
  if (realpathSync(source) === realpathSync(target)) return;
  cpSync(source, target, { recursive: true, force: true });
}
function syncSkills(dry: boolean, tools: string[]): boolean {
  let ok = true;
  for (const tool of tools) {
    const target = SKILL_TARGETS[tool];
    if (!target) {
      console.error(`  ERROR herramienta desconocida: ${tool}`);
      ok = false;
      continue;
    }
    if (!dry) mkdirSync(target, { recursive: true });
    console.log(`Skills → ${tool} (${target}):`);
    for (const s of CRITICAL_SKILLS) {
      const src = join(
        process.cwd(),
        s.root === 'opencode' ? join('.opencode', 'skills') : 'skills',
        s.dir,
      );
      if (!existsSync(join(src, 'SKILL.md'))) {
        console.error(`  ERROR skill sin SKILL.md: ${src}`);
        ok = false;
        continue;
      }
      if (dry) {
        console.log(`  (dry) skill ${s.dir} ← ${src}`);
        continue;
      }
      const dst = join(target, s.dir);
      try {
        copySkillTree(src, dst);
        if (tool === 'opencode') {
          console.log(`  OK skill ${s.dir}`);
          continue;
        }
        let content = readFileSync(join(src, 'SKILL.md'), 'utf8');
        // Codex requieren name+description en frontmatter; description ≤1024 chars.
        if (!/^---[\s\S]*?\nname:/.test(content)) {
          content = `---\nname: ${s.dir}\ndescription: ${s.dir} skill (Gentle-Vanguard stack)\n---\n${content}`;
        } else {
          content = content.replace(
            /^(description:\s*)([\s\S]*?)$/m,
            (_, p1: string, p2: string) => `${p1}${p2.length > 1000 ? p2.slice(0, 1000) : p2}`,
          );
        }
        writeFileAtomic(join(dst, 'SKILL.md'), content);
        console.log(`  OK skill ${s.dir}`);
      } catch (err) {
        // Un skill lockeado (EPERM transitorio de Windows) no tumba el sync entero.
        console.error(
          `  ERROR skill ${s.dir} (${tool}): ${err instanceof Error ? err.message : err}`,
        );
        ok = false;
      }
    }
  }
  return ok;
}
export function containsJsonComments(text: string): boolean {
  let inString = false;
  let escape = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escape) escape = false;
      else if (ch === '\\') escape = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === '/' && (text[i + 1] === '/' || text[i + 1] === '*')) return true;
  }
  return false;
}
export function writeFileAtomic(path: string, data: string): void {
  const tmp = `${path}.tmp-${process.pid}`;
  writeFileSync(tmp, data, 'utf8');
  const maxAttempts = 4;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      renameSync(tmp, path);
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      const transient = code === 'EPERM' || code === 'EACCES' || code === 'EBUSY';
      if (!transient || attempt === maxAttempts) {
        try {
          unlinkSync(tmp);
        } catch {
          /* el tmp residual es menos grave que el error original */
        }
        throw err;
      }
      // Sleep sincrónico (Atomics.wait) para el backoff sin async.
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100 * attempt);
    }
  }
}
export function selectedTargets(args: string[]): string[] {
  const i = args.indexOf('--tools');
  const flags = ['--sync', '--dry', '--dry-run', '--status', '--skills-only', '--tools'];
  if (
    i !== args.lastIndexOf('--tools') ||
    args.some((arg, n) => !(i >= 0 && n === i + 1) && !flags.includes(arg))
  )
    throw Error('Invalid sync options');
  const targets =
    i < 0 ? Object.keys(SKILL_TARGETS) : (args[i + 1] ?? '').split(',').map((t) => t.trim());
  if (targets.some((t) => !Object.hasOwn(SKILL_TARGETS, t)))
    throw Error('Unsupported skill target');
  return [...new Set(targets)];
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const targets = selectedTargets(args);
  if (
    !syncSkills(
      !args.includes('--sync') ||
        args.includes('--dry') ||
        args.includes('--dry-run') ||
        args.includes('--status'),
      targets,
    )
  )
    process.exitCode = 1;
}
