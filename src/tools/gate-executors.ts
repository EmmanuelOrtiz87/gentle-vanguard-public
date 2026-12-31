/** Static contracts for the remaining hooks, composite checks, pipeline and reusable jobs. */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { load } from 'js-yaml';
import {
  active,
  compositeCommands,
  type Gate,
  type Hooks,
  type Document,
  type Decl,
} from './gate-bindings.js';

// Deliberately independent of the live declarations. Changing an executor requires review.
export const contracts: [string, string, string, string][] = [
  [
    'ci-lint',
    'CI lint/js-ts',
    'eslint "scripts/**/*.ts" "src/**/*.ts" "skills/*/scripts/**/*.ts" --max-warnings 0',
    'block',
  ],
  [
    'ci-secretlint',
    'CI security/secretlint',
    'secretlint "**/*.{json,yml,yaml,md,env,toml,xml}" --secretlintrc .secretlintrc.json',
    'block',
  ],
  ['ci-tests', 'CI test/unit', 'node --import tsx src/review/test-runner-optimized.ts', 'block'],
  ['ci-typecheck', 'CI lint/js-ts', 'tsc --noEmit', 'block'],
  [
    'ci-universal-quality',
    'CI universal-quality/',
    'node --import tsx src/quality/universal-quality-gate.ts',
    'block',
  ],
  [
    'commit-msg-commitlint',
    'commit-msg commitlint',
    'node --import tsx src/hooks/commitlint.ts {1}',
    'block',
  ],
  [
    'commit-msg-session-track',
    'commit-msg commit-msg-session-track',
    'node --import tsx src/hooks/commit-msg-session-track-hook.ts --CommitMsgFile {1}',
    'warn',
  ],
  [
    'post-commit-codegraph',
    'post-commit codegraph-sync',
    'node --import tsx src/integrations/codegraph-post-modification-sync.ts --Trigger post-commit --Force',
    'warn',
  ],
  [
    'post-commit-hashline',
    'post-commit hashline-snapshot',
    'node --import tsx src/infrastructure/hashline-snapshot-hook.ts',
    'warn',
  ],
  [
    'pre-commit-accent-check',
    'pre-commit accent-check',
    "node --import tsx src/hooks/markdown-accent-check-hook.ts '{staged_files}'",
    'report',
  ],
  [
    'pre-commit-agent-reachability',
    'pre-commit agent-reachability',
    'node --import tsx src/ops/agent-reachability.ts',
    'block',
  ],
  [
    'pre-commit-app-typecheck-coverage',
    'pre-commit app-typecheck-coverage',
    'node --import tsx src/tools/app-typecheck-coverage-gate.ts',
    'block',
  ],
  [
    'pre-commit-apps-registry-coverage',
    'pre-commit apps-registry-coverage',
    'node --import tsx src/ops/app-registry-coverage.ts',
    'block',
  ],
  [
    'pre-commit-backups-docs',
    'pre-commit backups-docs',
    'node --import tsx src/tools/backups-gate.ts',
    'block',
  ],
  [
    'pre-commit-conflict-markers',
    'pre-commit conflict-markers',
    'node --import tsx src/tools/conflict-marker-gate.ts',
    'block',
  ],
  [
    'pre-commit-decks-facts-drift',
    'pre-commit decks-facts-drift',
    'node --import tsx src/tools/decks-facts-drift-gate.ts',
    'block',
  ],
  [
    'pre-commit-decks-guion-coverage',
    'pre-commit decks-guion-coverage',
    'node --import tsx src/tools/decks-guion-coverage-gate.ts',
    'block',
  ],
  [
    'pre-commit-docs-facts-drift',
    'pre-commit docs-facts-drift',
    'npm run docs:facts:check',
    'block',
  ],
  [
    'pre-commit-duplicate-mechanism',
    'pre-commit duplicate-mechanism',
    'npm run duplicates:check',
    'block',
  ],
  [
    'pre-commit-gitignore-source-guard',
    'pre-commit gitignore-source-guard',
    'node --import tsx src/tools/gitignore-source-guard.ts --staged',
    'block',
  ],
  [
    'pre-commit-glossary-export',
    'pre-commit glossary-export',
    'node --import tsx src/tools/glossary-export.ts --check',
    'block',
  ],
  [
    'pre-commit-hooks-declarations',
    'pre-commit hooks-declarations',
    'node --import tsx src/tools/hooks-verify.ts',
    'block',
  ],
  [
    'pre-commit-json-lint',
    'pre-commit json-lint',
    'node --import tsx src/tools/json-lint.ts {staged_files}',
    'block',
  ],
  [
    'pre-commit-karpathy',
    'pre-commit karpathy-enforcer',
    'node --import tsx src/hooks/karpathy-enforcer-hook.ts',
    'block',
  ],
  [
    'pre-commit-normative-audit',
    'pre-commit normative-audit',
    'node --import tsx src/hooks/normative-audit-hook.ts',
    'block',
  ],
  [
    'pre-commit-opencode-validation',
    'pre-commit opencode-validation',
    'node --import tsx src/hooks/pre-commit-opencode-validation.ts {staged_files}',
    'block',
  ],
  [
    'pre-commit-secretlint',
    'pre-commit secretlint',
    'node node_modules/secretlint/bin/secretlint.js --secretlintrc .secretlintrc.json {staged_files}',
    'block',
  ],
  [
    'pre-commit-secret-scanner',
    'pre-commit secret-scanner',
    'node --import tsx src/security/secret-scan-gate.ts --staged',
    'block',
  ],
  [
    'pre-commit-sensitive-files',
    'pre-commit sensitive-files',
    'node --import tsx src/hooks/sensitive-files-check-hook.ts',
    'block',
  ],
  [
    'pre-commit-skill-scan',
    'pre-commit skill-scan',
    "node --import tsx src/knowledge/scan-skill-hook.ts --StagedFiles '{staged_files}'",
    'block',
  ],
  [
    'pre-commit-skills-accessibility',
    'pre-commit skills-accessibility',
    'node --import tsx src/tools/skills-accessibility-gate.ts',
    'block',
  ],
  [
    'pre-commit-validate-tool-configs',
    'session validate-tool-configs',
    'node --import tsx src/core/validate-tool-configs.ts --quiet',
    'warn',
  ],
  [
    'pre-commit-workflow-lint',
    'pre-commit workflow-lint',
    'node --import tsx src/review/workflow-lint.ts {staged_files}',
    'block',
  ],
  [
    'e2e-real-smoke',
    'CHECKS e2e-real-smoke',
    'node --import tsx src/git/run-e2e-smoke.ts',
    'block',
  ],
  [
    'pre-push-academy-artifacts',
    'pre-push academy-artifacts',
    'npm run academy:artifacts',
    'block',
  ],
  ['pre-push-academy-delivery', 'pre-push academy-delivery', 'npm run academy:delivery', 'block'],
  ['pre-push-academy-gates', 'pre-push academy-gates', 'npm run academy:gates', 'block'],
  [
    'pre-push-app-design-gate',
    'CHECKS app-design-gate',
    'node --import tsx src/tools/app-design-gate.ts',
    'block',
  ],
  [
    'pre-push-app-registry',
    'CHECKS app-registry',
    'node --import tsx src/ops/app-registry.ts',
    'block',
  ],
  [
    'pre-push-audit',
    'pre-push ps1-refs-audit',
    'node --import tsx src/tools/audit-ps1-refs.ts',
    'report',
  ],
  [
    'pre-push-composite',
    'pre-push prepush-gate',
    'node --import tsx src/git/prepush-gate.ts --push-refs',
    'block',
  ],
  [
    'pre-push-container-scan',
    'CHECKS container-scan',
    'node --import tsx src/security/container-scan.ts scan --sbom sbom/gentle-vanguard-sbom.json --fail-on high --json',
    'block',
  ],
  [
    'pre-push-deadcode-ratchet',
    'CHECKS deadcode-ratchet',
    'node --import tsx src/ops/deadcode-ratchet.ts',
    'block',
  ],
  [
    'pre-push-catch-swallow',
    'CHECKS catch-swallow',
    'node --import tsx src/tools/catch-swallow-gate.ts',
    'block',
  ],
  [
    'pre-push-declaration-audit',
    'CHECKS declaration-audit',
    'node --import tsx src/tools/declaration-audit.ts',
    'block',
  ],
  [
    'pre-push-dependabot-alerts',
    'pre-push dependabot-alerts',
    'node --import tsx src/tools/dependabot-alerts-gate.ts --soft-indeterminate',
    'block',
  ],
  ['pre-push-gates-selftest', 'CHECKS gates-selftest', 'npm run gates:selftest --silent', 'block'],
  [
    'pre-push-gates-verify',
    'CHECKS gates-verify',
    'node --import tsx src/tools/quality-gates-verify.ts',
    'block',
  ],
  [
    'pre-push-gates-stats',
    'CHECKS gates-stats',
    'node --import tsx src/tools/quality-gates-stats.ts --check',
    'block',
  ],
  [
    'pre-push-config-schemas',
    'CHECKS config-schemas',
    'node --import tsx src/core/config-loader.ts --validate-all',
    'block',
  ],
  [
    'pre-push-process-launchers',
    'CHECKS process-launchers',
    'node --experimental-strip-types src/tools/check-process-launchers.ts --ratchet',
    'block',
  ],
  [
    'pre-push-models-alignment',
    'CHECKS models-alignment',
    'node --import tsx src/git/check-models.ts',
    'block',
  ],
  [
    'pre-push-npm-audit',
    'CHECKS npm-audit',
    'node --import tsx src/infrastructure/npm-audit-pre-push.ts --AuditLevel moderate',
    'block',
  ],
  [
    'pre-push-orchestrator',
    'CHECKS orchestrator-auto-fix',
    'node --import tsx src/orchestration/orchestrate-auto-fix.ts --Fix',
    'block',
  ],
  [
    'pre-push-orphans',
    'CHECKS orphans',
    'node --import tsx src/tools/orphan-module-gate.ts --strict',
    'block',
  ],
  [
    'pre-push-runtime-retention',
    'CHECKS runtime-retention',
    'node --import tsx src/ops/runtime-retention-notify.ts',
    'block',
  ],
  [
    'pre-push-sbom-generate',
    'CHECKS sbom-generate',
    'node --import tsx src/security/generate-sbom.ts --output sbom/gentle-vanguard-sbom.json --format json',
    'block',
  ],
  [
    'pre-push-script-policy',
    'CHECKS script-policy',
    'node --import tsx src/tools/script-policy-gate.ts --check',
    'block',
  ],
  [
    'pre-push-secret-scan',
    'CHECKS secret-scan',
    'node --import tsx src/security/secret-scan-gate.ts --base resolveSecretScanBase() --head HEAD',
    'block',
  ],
  [
    'pre-push-sh-launcher-audit',
    'CHECKS sh-launcher-audit',
    'node --import tsx src/tools/sh-launcher-audit.ts',
    'block',
  ],
  [
    'pre-push-siem-audit',
    'CHECKS audit-check',
    'node --import tsx src/infrastructure/siem-audit-bridge.ts --Scope quick',
    'block',
  ],
  [
    'pre-push-skills-governance-ratchet',
    'CHECKS skills-governance-ratchet',
    'node --import tsx src/skills/skill-governance-audit.ts --check',
    'block',
  ],
  [
    'pre-push-skills-quality-gate',
    'CHECKS skills-quality-gate',
    'node --import tsx src/skills/skill-quality-audit.ts --gate',
    'block',
  ],
  [
    'pre-push-skills-refs',
    'CHECKS skills-refs',
    'node --import tsx src/tools/check-skill-references.ts',
    'block',
  ],
  [
    'pre-push-skills-size',
    'CHECKS skills-size',
    'node --import tsx src/tools/check-skill-sizes.ts',
    'block',
  ],
  [
    'pre-push-stack-audit-apps',
    'CHECKS stack-audit-apps',
    'node --import tsx src/ops/stack-audit-apps.ts',
    'warn',
  ],
  [
    'pre-push-start-command-audit',
    'CHECKS start-command-audit',
    'node --import tsx src/tools/start-command-audit.ts',
    'block',
  ],
  ['mcp-policy-drift', 'pre-push mcp-policy-drift', 'npm run mcp:policy', 'block'],
  [
    'models-inference-probe',
    'session model-inference-probe',
    'node --import tsx src/tools/model-inference-probe.ts --local-only --reuse-fresh --timeout 6000 --local-timeout 90000',
    'warn',
  ],
  [
    'token-safety-audit',
    'CHECKS token-safety-audit',
    'node --import tsx src/tokens/token-safety.ts --strict',
    'block',
  ],
];
const scripts: Record<string, string> = {
  'docs:facts:check': 'node --import tsx src/tools/docs-facts-drift-gate.ts',
  'duplicates:check': 'node --import tsx src/tools/duplicate-mechanism-gate.ts',
  'academy:artifacts': 'node apps/academy-web/scripts/verify-generated-artifacts.mjs',
  'academy:delivery': 'node apps/academy-portal/scripts/verify-delivery-contract.mjs',
  'academy:gates': 'node apps/academy-web/scripts/verify-academy-gates.mjs',
  'gates:selftest':
    'node --import tsx --test src/tools/skills-accessibility-gate.test.ts src/tools/conflict-marker-gate.test.ts src/tools/gitignore-source-guard.test.ts src/tools/dependabot-alerts-gate.test.ts src/tools/app-typecheck-coverage-gate.test.ts src/tools/app-design-gate.test.ts src/tools/skills-surfaces.test.ts src/tools/decks-guion-coverage-gate.test.ts src/tools/quality-gates-verify.test.ts src/tools/decks-facts-drift-gate.test.ts src/tools/glossary-export.test.ts src/tools/script-policy-gate.test.ts src/ops/stack-audit-apps.test.ts src/monitor/multi-channel-alert.test.ts src/tokens/token-spike-guard.test.ts src/tools/visual-sweep.test.ts src/tools/model-inference-probe.test.ts src/tools/orphan-module-gate.test.ts && node src/tools/src-tests-runner.mjs',
  'mcp:policy': 'node --import tsx src/tools/mcp-doctor.ts --policy',
};
const ciScripts: Record<string, string> = {
  'ci-tests': 'test',
  'ci-lint': 'lint',
  'ci-typecheck': 'typecheck',
  'ci-secretlint': 'secretlint',
  'ci-universal-quality': 'quality:universal',
};
type SessionStep = {
  id: string;
  enabled: boolean;
  script: string;
  args: string;
  required: boolean;
  lazy?: boolean;
};

export function executorBindings(
  root: string,
  gates: Gate[],
  read = (path: string) =>
    existsSync(join(root, path)) ? readFileSync(join(root, path), 'utf8') : '',
) {
  const result = new Map<string, string[]>();
  const yaml = (file: string) => load(read(file) || '{}') as Document | null;
  const ciPath = '.github/workflows/ci.yml';
  const ci = yaml(ciPath);
  const hooks = load(read('.lefthook.yml') || '{}') as Hooks | null;
  const declarations: Decl[] = JSON.parse(read('config/declarations.json') || '{}').gates ?? [];
  const pkg: Record<string, string> = JSON.parse(read('package.json') || '{}').scripts ?? {};
  const pipeline: SessionStep[] =
    JSON.parse(read('config/session-autostart.config.json') || '{}').pipeline?.steps ?? [];
  const composite = compositeCommands(read('src/git/prepush-gate.ts'));
  for (const [id, where, command, mode] of contracts) {
    result.set(id, []);
    const [kind, key] = where.split(' ');
    const stage =
      kind === 'CI' ? 'ci' : kind === 'session' ? 'runtime' : kind === 'CHECKS' ? 'pre-push' : kind;
    const group = gates.filter((g) => g.id === id),
      gate = group[0];
    const rows = declarations.filter((d) => d.id === id),
      decl = rows[0];
    if (
      group.length !== 1 ||
      rows.length !== 1 ||
      gate.enforced !== true ||
      gate.stage !== stage ||
      gate.required !== (mode === 'block') ||
      gate.failureAction !== mode ||
      gate.command !== command
    )
      continue;
    const script = command.match(/^npm run (\S+)/)?.[1];
    if (script && (!scripts[script] || pkg[script] !== scripts[script])) continue;
    const paths =
      (script ? scripts[script] : command).match(/(?:^| )(?:src|apps)\/[\w./-]+\.(?:ts|mjs)\b/g) ??
      [];
    if (paths.some((path) => !read(path.trim()).trim())) continue;
    if (kind === 'CI') {
      const [job, sub] = key.split('/');
      const caller = ci?.jobs?.[job],
        name = ciScripts[id];
      if (
        decl.executor !== 'workflow' ||
        decl.workflow !== ciPath ||
        !active(caller) ||
        pkg[name] !== command
      )
        continue;
      let target = caller;
      if (sub) {
        const file =
          '.github/workflows/reusable-' + (job === 'security' ? 'security-scan' : job) + '.yml';
        if (caller?.uses !== './' + file) continue;
        const called = yaml(file);
        if (!Object.hasOwn(called?.on ?? {}, 'workflow_call')) continue;
        target = called?.jobs?.[sub];
      }
      if (!active(target) || !target?.steps?.some((s) => active(s) && s.run === 'pnpm ' + name))
        continue;
    } else {
      if (decl.executor !== 'local' || decl.command !== key) continue;
      if (kind === 'session') {
        const matches = pipeline.filter((p) => p.id === key),
          step = matches[0];
        if (
          matches.length !== 1 ||
          step.enabled !== true ||
          step.lazy ||
          step.required !== false ||
          'node --import tsx ' + step.script + ' ' + step.args !== command
        )
          continue;
      } else {
        const hook = hooks?.[stage],
          check = kind === 'CHECKS';
        const step = hook?.commands?.[check ? 'prepush-gate' : key];
        if (
          !hook ||
          hook.skip !== undefined ||
          !active(step) ||
          step?.run !== (check ? 'node --import tsx src/git/prepush-gate.ts --push-refs' : command)
        )
          continue;
        if (check && composite.get(key) !== command) continue;
      }
    }
    result.set(id, [where + ' → ' + command]);
  }
  return result;
}
