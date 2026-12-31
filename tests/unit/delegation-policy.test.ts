/**
 * delegation-policy.test.ts — ADR-0027 + HUMAN-IN-THE-LOOP cableados a la ruta
 * real de delegación (GB-20261120): toda delegación pasa por el motor de
 * política fail-closed ANTES de ejecutarse. deny bloquea; require_approval
 * bloquea con aprobadores (HITL); error del motor → deny (fail-closed).
 */
import { strict as assert } from 'node:assert';
import { after, afterEach, test } from 'node:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  evaluateDelegationPolicy,
  setDelegationPolicyEngine,
} from '../../src/orchestration/agent-delegator.js';
import {
  PolicyEngine,
  govern,
  GovernanceDenied,
  type Policy,
} from '../../src/security/policy-engine/policy-engine.js';

const dir = mkdtempSync(join(tmpdir(), 'gv-policy-'));
const options = { auditLogPath: join(dir, 'audit.jsonl') };
after(() => rmSync(dir, { recursive: true, force: true }));
afterEach(() => setDelegationPolicyEngine(undefined));
let index = 0;

function tempPolicy(yaml: string): string {
  const path = join(dir, `policy-${++index}.yaml`);
  writeFileSync(path, yaml);
  return path;
}

const POLICY_YAML = (rules: string) => `apiVersion: v1
name: gv-test-policy
defaultAction: deny
rules:
${rules}
`;

test('delegación estándar está permitida por la política del repo (allow-agent-delegation)', () => {
  // Motor default del repo: config/policies/gv-core-tool-safety.yaml
  setDelegationPolicyEngine(new PolicyEngine(undefined, options));
  const result = evaluateDelegationPolicy({ agent: 'editorial-agent', task: 'resume este texto' });
  assert.equal(result, null, `la delegación estándar debe fluir, bloqueó con: ${result}`);
});

test('una regla deny sobre el agente bloquea la delegación con mensaje honesto', () => {
  const path = tempPolicy(
    POLICY_YAML(
      `  - name: deny-maintenance\n` +
        `    condition: action.tool == 'maintenance-agent'\n` +
        `    action: deny\n` +
        `    priority: 100\n` +
        `    description: "Maintenance delegado denegado en este entorno."\n`,
    ),
  );
  setDelegationPolicyEngine(new PolicyEngine([path], options));
  try {
    const result = evaluateDelegationPolicy({ agent: 'maintenance-agent', task: 'limpiar' });
    assert.ok(result?.startsWith('[POLICY:deny]'), `debe bloquear con deny: ${result}`);
  } finally {
    setDelegationPolicyEngine(undefined);
  }
});

test('require_approval bloquea con HITL y aprobadores (owner)', () => {
  const path = tempPolicy(
    POLICY_YAML(
      `  - name: hitl-finance\n` +
        `    condition: action.tool == 'finance-agent'\n` +
        `    action: require_approval\n` +
        `    priority: 100\n` +
        `    approvers: ["owner"]\n` +
        `    description: "Operaciones financieras requieren aprobación del owner."\n`,
    ),
  );
  setDelegationPolicyEngine(new PolicyEngine([path], options));
  try {
    const result = evaluateDelegationPolicy({ agent: 'finance-agent', task: 'forecast Q1' });
    assert.ok(result?.includes('[POLICY:require_approval]'), `debe pedir aprobación: ${result}`);
    assert.ok(result?.includes('owner'), `debe nombrar a los aprobadores: ${result}`);
  } finally {
    setDelegationPolicyEngine(undefined);
  }
});

const allow = POLICY_YAML(`  - name: base
    condition: action.type == 'agent_delegation'
    action: allow
    priority: 10`);
const request = { agent: 'demo', task: 'entrada sintética privada' };

for (const [name, source] of Object.entries({
  ausente: null,
  corrupta: 'apiVersion: v1\nname: demo\nrules: [',
  'sin defaultAction': allow.replace('defaultAction: deny', ''),
  'defaultAction desconocida': allow.replace('defaultAction: deny', 'defaultAction: permit'),
  'sin reglas': 'apiVersion: v1\nname: demo\ndefaultAction: allow',
  'reglas vacías': 'apiVersion: v1\nname: demo\ndefaultAction: allow\nrules: []',
  'regla truncada': allow + '  - name: incomplete\n    condition: true',
  'acción desconocida': allow + '  - name: incomplete\n    condition: true\n    action: permit',
  'condición vacía': allow + '  - name: incomplete\n    condition: " "\n    action: deny',
  'condición incompleta':
    allow + '  - name: incomplete\n    condition: action.tool ==\n    action: deny',
  'prioridad inválida': allow.replace('priority: 10', 'priority: abc'),
  'regex inválida':
    allow + "  - name: broken\n    condition: action.tool matches '['\n    action: deny",
})) {
  test(`bloquea política ${name} antes de delegar`, () => {
    const path = source === null ? join(dir, 'missing.yaml') : tempPolicy(source);
    const engine = new PolicyEngine([path], options);
    setDelegationPolicyEngine(engine);
    const result = evaluateDelegationPolicy(request);
    assert.ok(result && result.startsWith('[POLICY:deny]'));
    assert.ok(!result.includes(request.task));
    assert.deepEqual(engine.getPoliciesInfo(), []);
  });
}

test('descarta toda la carga parcial en ambos órdenes y rechaza nombres duplicados', () => {
  const good = tempPolicy(allow);
  const broken = tempPolicy('invalid: [');
  for (const paths of [[], [good, broken], [broken, good], [good, tempPolicy(allow)]]) {
    const engine = new PolicyEngine(paths, options);
    setDelegationPolicyEngine(engine);
    assert.match(evaluateDelegationPolicy(request) ?? '', /^\[POLICY:deny\]/);
    assert.deepEqual(engine.getPoliciesInfo(), []);
  }
});

test('acepta archivos completos de ambos formatos y respeta prioridades', () => {
  const path = tempPolicy(
    allow +
      `  - name: restricted
    condition: action.tool == 'demo'
    action: require_approval
    approvers: [owner]
    priority: 100`,
  );
  setDelegationPolicyEngine(new PolicyEngine([path], options));
  assert.match(evaluateDelegationPolicy(request) ?? '', /^\[POLICY:require_approval\].*owner/);
  assert.equal(evaluateDelegationPolicy({ ...request, agent: 'otro' }), null);
  const shell = new PolicyEngine(
    [join(import.meta.dirname, '../../policies/shell-commands.yaml')],
    options,
  );
  assert.equal(shell.getPoliciesInfo()[0]?.name, 'shell-commands');
});

test('govern inline valida la política antes de invocar el doble', () => {
  const policy: Policy = {
    apiVersion: 'v1',
    kind: 'Policy',
    metadata: { name: 'demo' },
    spec: { defaultAction: 'deny', rules: [{ name: 'ok', condition: 'true', action: 'allow' }] },
  };
  let calls = 0;
  const fake = () => ++calls;
  assert.equal(govern(fake, { ...options, policy })(), 1);
  const invalid = { ...policy, spec: { rules: policy.spec.rules } } as Policy;
  assert.throws(() => govern(fake, { ...options, policy: invalid })(), GovernanceDenied);
  assert.equal(calls, 1);
});

test('error del motor → fail-closed (deny), nunca abierto en silencio', () => {
  const broken = {
    evaluate: () => {
      throw new Error('config corrupta');
    },
  } as unknown as PolicyEngine;
  setDelegationPolicyEngine(broken);
  try {
    const result = evaluateDelegationPolicy({ agent: 'ops-agent', task: 'x' });
    assert.ok(
      result?.includes('[POLICY:deny]') && result?.includes('Fail-closed'),
      `debe fail-closed: ${result}`,
    );
  } finally {
    setDelegationPolicyEngine(undefined);
  }
});
