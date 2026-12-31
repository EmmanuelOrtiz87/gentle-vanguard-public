import { test } from 'node:test';
import assert from 'node:assert';
import { cpSync, mkdtempSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { auditTools, jsonHasServers } from '../../src/integrations/tool-interoperability-audit.ts';
import { CRITICAL_SKILLS } from '../../src/integrations/skill-sync.ts';
import { workspaceSkills } from '../../src/integrations/workspace-skills.ts';
import { symlinkSync, realpathSync } from 'node:fs';

test('workspace links preserve the canon and a second run is a no-op', () => {
  const { root } = fixture();
  addCriticalProjectSkills(root);
  const pending = workspaceSkills(root);
  assert.equal(pending.length, CRITICAL_SKILLS.length);
  assert.equal(existsSync(join(root, '.agents')), false);
  assert.deepEqual(workspaceSkills(root, true), pending);
  assert.deepEqual(workspaceSkills(root, true), []);
  assert.equal(
    realpathSync(pending[0]),
    realpathSync(join(root, 'skills', CRITICAL_SKILLS[0].dir)),
  );
});

test('workspace conflicts and redirected parents stop before creating links', () => {
  const { root, home } = fixture();
  addCriticalProjectSkills(root);
  const paths = workspaceSkills(root);
  mkdirSync(paths.at(-1)!, { recursive: true });
  assert.throws(() => workspaceSkills(root, true), /conflict/);
  assert.equal(existsSync(paths[0]), false);
  const other = fixture().root;
  symlinkSync(home, join(other, '.agents'), process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => workspaceSkills(other, true), /Invalid workspace directory/);
  assert.equal(existsSync(join(home, 'skills')), false);
});
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'gv-skills-repo-'));
  const home = mkdtempSync(join(tmpdir(), 'gv-skills-home-'));
  const appData = mkdtempSync(join(tmpdir(), 'gv-skills-appdata-'));
  mkdirSync(join(root, 'config'), { recursive: true });
  writeFileSync(join(root, 'AGENTS.md'), '# canon\n');
  return { root, home, appData };
}
function addCriticalProjectSkills(root: string): void {
  for (const skill of CRITICAL_SKILLS) {
    const sourceRoot =
      skill.root === 'opencode' ? join(root, '.opencode', 'skills') : join(root, 'skills');
    const source = join(sourceRoot, skill.dir);
    const content = `---\nname: ${skill.dir}\ndescription: ${skill.dir} capability\n---\n`;
    mkdirSync(source, { recursive: true });
    writeFileSync(join(source, 'SKILL.md'), content);
    cpSync(source, join(root, '.github', 'skills', skill.dir), { recursive: true });
    cpSync(source, join(root, '.antigravity', 'skills', skill.dir), { recursive: true });
  }
}
test('jsonHasServers: mcpServers y servers no vacíos, sin leer valores', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gv-skills-json-'));
  const ok1 = join(dir, 'a.json');
  const ok2 = join(dir, 'b.json');
  const empty = join(dir, 'c.json');
  const broken = join(dir, 'd.json');
  writeFileSync(ok1, '{"mcpServers":{"rea":{"command":"node"}}}');
  writeFileSync(ok2, '{"servers":{"x":{}}}');
  writeFileSync(empty, '{"mcpServers":{}}');
  writeFileSync(broken, '{oops');
  assert.equal(jsonHasServers(ok1), true);
  assert.equal(jsonHasServers(ok2), true);
  assert.equal(jsonHasServers(empty), false);
  assert.equal(jsonHasServers(broken), false);
  assert.equal(jsonHasServers(join(dir, 'no-existe.json')), false);
});

test('la auditoría separa destinos y vuelve a leer el canon en cada ejecución', () => {
  const { root, home, appData } = fixture();
  addCriticalProjectSkills(root);
  const skill = CRITICAL_SKILLS.find((s) => s.root !== 'opencode')!;
  const assets = () =>
    auditTools(root, home, appData)
      .filter((row) => ['GitHub Copilot', 'Antigravity'].includes(row.tool))
      .map((row) => row.assets);
  writeFileSync(join(root, '.antigravity', 'skills', skill.dir, 'SKILL.md'), 'actualizado');
  assert.deepEqual(assets(), ['fresh', 'stale']);
  writeFileSync(join(root, 'skills', skill.dir, 'SKILL.md'), 'actualizado');
  assert.deepEqual(assets(), ['stale', 'fresh']);
});
