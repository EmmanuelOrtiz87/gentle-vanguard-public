/** Verify static wiring separately from runtime evidence. */
import { executorBindings } from './gate-executors.js';
import { existsSync, readFileSync } from 'node:fs';
import { gateBindings } from './gate-bindings.js';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

interface Gate {
  id: string;
  name?: string;
  stage?: string;
  enforced?: boolean;
  command?: string;
  enforcer?: string;
  /** Tool or script that implements the gate (e.g. "eslint", "deadcode-ratchet.ts"). */
  tool?: string;
}

function repoRoot(): string {
  let dir = process.cwd();
  for (let i = 0; i < 6; i += 1) {
    if (existsSync(join(dir, 'config', 'quality-gates.json'))) return dir;
    const parent = join(dir, '..');
    if (parent === dir) break;
    dir = parent;
  }
  return process.cwd();
}

function main(): void {
  const root = repoRoot();
  const reportOnly = process.argv.includes('--report');

  const gatesFile = JSON.parse(
    readFileSync(join(root, 'config', 'quality-gates.json'), 'utf8'),
  ) as { gates?: Gate[] };
  const gates = gatesFile.gates ?? [];
  const drifted: { id: string; stage?: string; command?: string; keys: string[] }[] = [];
  const verified: { id: string; refs: string[] }[] = [];

  /**
   * Reverse invariant: the catalog must COVER reality, not only claim it.
   *
   * Checking "every declared gate has an execution" is one half. The other
   * half is "every check the pre-push composite actually runs is declared in
   * the catalog" — otherwise a new check can be added to the composite and
   * stay invisible in the catalog forever (the composite ran 24 checks while
   * the catalog described 3 of them).
   *
   * Test files are excluded: they are the negative contracts OF the gates
   * already declared, not independent gates.
   */
  function uncataloguedCompositeScripts(): string[] {
    const prepush = join(root, 'src', 'git', 'prepush-gate.ts');
    if (!existsSync(prepush)) return [];
    const text = readFileSync(prepush, 'utf8');
    const scripts = new Set<string>();
    for (const match of text.matchAll(/'(src\/[\w./-]+\.(?:ts|mjs))'/g)) {
      scripts.add(match[1].split('/').pop()!);
    }
    const declared = new Set(
      gates.map((g) => (g.tool ?? '').split('/').pop()).filter((t): t is string => Boolean(t)),
    );
    return [...scripts].filter((s) => !s.endsWith('.test.ts') && !declared.has(s));
  }

  const bindings = new Map([...gateBindings(root, gates), ...executorBindings(root, gates)]);
  for (const [id, refs] of bindings) {
    if (refs.length) verified.push({ id, refs });
    else
      drifted.push({ id, stage: gates.find((g) => g.id === id)?.stage, keys: ['execution chain'] });
  }
  for (const gate of gates) {
    if (bindings.has(gate.id)) continue;
    if (gate.enforced !== true) continue;
    drifted.push({ id: gate.id, stage: gate.stage, keys: ['missing contract'] });
  }
  const uncatalogued = uncataloguedCompositeScripts();

  console.log(
    `gates:verify -> ${verified.length} referencias estáticas (${bindings.size} cadenas estrictas), ${drifted.length} sin evidencia suficiente` +
      (uncatalogued.length ? `, ${uncatalogued.length} checks del composite sin catalogar` : ''),
  );
  for (const v of verified) console.log(`  OK   ${v.id} (${v.refs[0]})`);
  for (const d of drifted) {
    console.log(
      `  DRIFT ${d.id} [${d.stage}] :: ${d.command ?? '(sin comando)'}${
        d.keys.length ? ` (buscado: ${d.keys.slice(0, 4).join(', ')})` : ''
      }`,
    );
  }
  for (const s of uncatalogued) {
    console.log(`  UNCOVERED ${s} — el composite pre-push lo ejecuta y el catalogo no lo declara`);
  }

  if (drifted.length && !reportOnly) {
    console.error(
      `gates:verify -> ${drifted.length} gate(s) declarados como enforced sin ejecucion real. ` +
        'Revisá el contrato y el ejecutor declarado.',
    );
    process.exit(1);
  }
  if (uncatalogued.length && !reportOnly) {
    console.error(
      `gates:verify -> ${uncatalogued.length} check(s) del composite pre-push sin entrada en ` +
        'config/quality-gates.json. Cataloga el gate nuevo o el catalogo queda incompleto.',
    );
    process.exit(1);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
