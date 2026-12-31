/** Selected gate contracts: verify wiring, not a successful run or model assurance. */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { load } from 'js-yaml';
import ts from 'typescript';

type Step = {
  run?: string;
  uses?: string;
  if?: unknown;
  'continue-on-error'?: unknown;
  skip?: unknown;
  steps?: Step[];
};
export type Gate = {
  id: string;
  stage?: string;
  command?: string;
  required?: boolean;
  enforced?: boolean;
  failureAction?: string;
  enforcer?: string;
};
export type Decl = { id: string; executor: string; command?: string; workflow?: string };
export type Document = { jobs?: Record<string, Step>; on?: Record<string, unknown> };
export type Hooks = Record<string, { commands?: Record<string, Step>; skip?: unknown }>;
const checks = new Map([
  ['dashboard-ci-build', ['dashboard-build', 'dashboard:build', 'build']],
  ['dashboard-ci-lint', ['dashboard-lint', 'dashboard:lint', 'lint']],
  ['pre-push-owasp-agentic-2026', ['owasp-agentic', 'owasp:top10:agentic', '']],
]);
export const boundIds = ['ci-format', 'pre-commit-format', ...checks.keys()];

export function active(step: Step | undefined) {
  return step && step.if === undefined && step.skip === undefined && !step['continue-on-error'];
}

function source(text: string) {
  return ts.createSourceFile('gate.ts', text, ts.ScriptTarget.Latest, true);
}
// Match executable nodes, ignoring formatting and comments.
function containsExpression(tree: ts.Node, expected: string) {
  const printer = ts.createPrinter({ removeComments: true });
  const render = (node: ts.Node) =>
    printer.printNode(ts.EmitHint.Unspecified, node, node.getSourceFile());
  const statement = source(expected).statements[0] as ts.ExpressionStatement;
  const target = render(statement.expression);
  const visit = (node: ts.Node): boolean =>
    (node.kind === statement.expression.kind && render(node) === target) ||
    !!ts.forEachChild(node, visit);
  return visit(tree);
}
export function compositeCommands(text: string) {
  const result = new Map<string, string>();
  const file = source(text);
  const arrays = file.statements
    .filter(ts.isVariableStatement)
    .flatMap((s) => [...s.declarationList.declarations])
    .filter((d) => d.name.getText(file) === 'CHECKS');
  const init = arrays[0]?.initializer;
  if (arrays.length !== 1 || !init || !ts.isArrayLiteralExpression(init)) return result;
  const matches = init.elements.filter(ts.isObjectLiteralExpression).map((obj) => {
    const props = new Map<string, string[]>();
    for (const p of obj.properties) {
      if (!ts.isPropertyAssignment(p)) continue;
      const v = p.initializer;
      if (ts.isStringLiteral(v)) props.set(p.name.getText(file), [v.text]);
      if (ts.isArrayLiteralExpression(v))
        props.set(
          p.name.getText(file),
          v.elements.map((e) => {
            if (ts.isStringLiteral(e)) return e.text === 'resolveSecretScanBase()' ? '' : e.text;
            return ts.isCallExpression(e) && e.getText(file) === 'resolveSecretScanBase()'
              ? e.getText(file)
              : '';
          }),
        );
    }
    return props;
  });
  const main = file.statements.find((s) => ts.isFunctionDeclaration(s) && s.name?.text === 'main');
  if (
    !main ||
    !(
      containsExpression(
        main,
        "appAuditRuns ? CHECKS : CHECKS.filter((c) => c.name !== 'stack-audit-apps')",
      ) &&
      containsExpression(
        main,
        "checks.filter((check) => check.name !== 'stack-audit-apps' && check.name !== 'perf-baseline')",
      ) &&
      containsExpression(main, 'await runChecks(parallelChecks)') &&
      containsExpression(main, 'evaluateGate(results, nonBlocking, fence)') &&
      containsExpression(main, 'process.exitCode = allPass ? 0 : 1') &&
      containsExpression(main, 'new Set<string>()')
    )
  )
    return result;
  const seen = new Set<string>();
  for (const props of matches) {
    const name = props.get('name')?.[0],
      cmd = props.get('command')?.[0],
      args = props.get('args');
    if (!name) continue;
    if (seen.has(name)) {
      result.delete(name);
      continue;
    }
    seen.add(name);
    if (!args || !cmd || [cmd, ...args].some((arg) => !arg || /\s/.test(arg))) continue;
    if (name === 'stack-audit-apps') {
      if (
        !containsExpression(main, 'results.push(await runOne(appAudit, appAuditArgs, progress))') ||
        !containsExpression(main, "nonBlocking.add('stack-audit-apps')")
      )
        continue;
    } else if (containsExpression(main, "nonBlocking.add('" + name + "')")) continue;
    result.set(name, [cmd, ...args].join(' '));
  }
  return result;
}

/** Inject reads to exercise missing links without modifying the repository. */
export function gateBindings(
  root: string,
  gates: Gate[],
  read = (path: string) =>
    existsSync(join(root, path)) ? readFileSync(join(root, path), 'utf8') : '',
) {
  const hooks = load(read('.lefthook.yml').trim() || '{}') as Hooks | null;
  const ci = load(read('.github/workflows/ci.yml').trim() || '{}') as Document | null;
  const lint = load(read('.github/workflows/reusable-lint.yml').trim() || '{}') as Document | null;
  const declarations =
    (JSON.parse(read('config/declarations.json') || '{}') as { gates?: Decl[] }).gates ?? [];
  const scripts = (path: string) =>
    (JSON.parse(read(path) || '{}') as { scripts?: Record<string, string> }).scripts ?? {};
  const pkg = scripts('package.json');
  const app = scripts('apps/web-dashboard/package.json');
  const composite = compositeCommands(read('src/git/prepush-gate.ts'));
  const result = new Map<string, string[]>();
  for (const id of boundIds) {
    const group = gates.filter((g) => g.id === id);
    const gate = group[0];
    const rows = declarations.filter((d) => d.id === id);
    const decl = rows[0];
    result.set(id, []);
    if (
      group.length !== 1 ||
      !gate.enforced ||
      gate.required !== true ||
      gate.failureAction !== 'block' ||
      rows.length !== 1
    )
      continue;
    if (id === 'ci-format') {
      const job = ci?.jobs?.lint;
      const format = lint?.jobs?.format;
      if (
        gate.stage === 'ci' &&
        gate.command === 'pnpm format:check' &&
        decl.executor === 'workflow' &&
        decl.workflow === '.github/workflows/ci.yml' &&
        active(job) &&
        job?.uses === './.github/workflows/reusable-lint.yml' &&
        Object.hasOwn(lint?.on ?? {}, 'workflow_call') &&
        active(format) &&
        format?.steps?.some((s) => active(s) && s.run === 'pnpm format:check') &&
        pkg['format:check']?.trim() ===
          'pnpm prettier --check "**/*.{md,json,yml,yaml,ts,js,html,css}"'
      )
        result.set(id, ['ci.yml#lint → reusable-lint.yml#format → format:check']);
      continue;
    }
    if (
      decl.executor !== 'local' ||
      gate.stage !== (id === 'pre-commit-format' ? 'pre-commit' : 'pre-push')
    )
      continue;
    const stage = hooks?.[gate.stage];
    if (!stage || stage.skip !== undefined) continue;
    if (id === 'pre-commit-format') {
      const step = stage.commands?.['format-check'];
      const path = 'src/hooks/format-check-hook.ts';
      const command = 'node --import tsx ' + path;
      const text = read(path);
      if (
        active(step) &&
        step?.run === command &&
        gate.command === command &&
        decl.command === 'format-check' &&
        containsExpression(source(text), 'prettier.check(file.staged, options)')
      )
        result.set(id, ['.lefthook.yml#pre-commit.format-check → ' + path]);
      continue;
    }
    const [name, script, task] = checks.get(id)!;
    const step = stage.commands?.['prepush-gate'];
    if (
      !active(step) ||
      step?.run !== 'node --import tsx src/git/prepush-gate.ts --push-refs' ||
      decl.command !== script ||
      gate.command !== 'npm run ' + script ||
      composite.get(name) !== 'npm run ' + script
    )
      continue;
    if (task) {
      if (
        pkg[script] !== 'cd apps/web-dashboard && pnpm ' + task ||
        app[task] !==
          (task === 'build'
            ? 'tsc && vite build'
            : 'eslint . --report-unused-disable-directives --max-warnings 0')
      )
        continue;
    } else if (
      !/^(?:npx tsx|node --import tsx) src\/security\/owasp\/owasp-agentic-top10\.ts report --agentic --strict$/.test(
        pkg[script] ?? '',
      ) ||
      !containsExpression(
        source(read('src/security/owasp/owasp-agentic-top10.ts')),
        'process.exit(report.strictPass ? 0 : 1)',
      )
    )
      continue;
    result.set(id, ['.lefthook.yml#pre-push → src/git/prepush-gate.ts#' + name + ' → ' + script]);
  }
  return result;
}
