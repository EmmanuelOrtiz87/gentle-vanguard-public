import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  BEGIN,
  END,
  isAllowedArea,
  renderScope,
  replaceScope,
} from '../../scripts/alexandria/sync-area-scope.js';

const policy = JSON.parse(
  readFileSync(
    new URL('../../config/alexandria-documentation-policy.json', import.meta.url),
    'utf8',
  ),
);

test('legacy Payment Engine stays eligible without admitting other areas', () => {
  assert.equal(isAllowedArea(policy, 'Payment Engine'), true);
  assert.equal(isAllowedArea(policy, 'Payment'), true);
  assert.equal(isAllowedArea(policy, 'BSS'), true);
  for (const area of [
    'QA',
    'Product & UX',
    'Operations & Observability',
    'PNL',
    'Themis',
    'Toolbox',
  ]) {
    assert.equal(isAllowedArea(policy, area), false, area);
  }
});

test('scope repair preserves the surrounding prompt and replaces stale rules', () => {
  const generated = renderScope(policy);
  const source = `before\n${BEGIN}\nobsolete rule\n${END}\nafter`;
  const result = replaceScope(source, generated);
  assert.equal(result, `before\n${generated}\nafter`);
  assert.equal(replaceScope(result, generated), result);
  assert.match(result, /Billing, Magento, Payment, Frontend, Backend, BSS/);
  assert.doesNotMatch(result, /obsolete rule/);
});

test('missing or ambiguous markers cannot silently append a competing scope', () => {
  const generated = renderScope(policy);
  for (const source of ['', END + BEGIN, BEGIN + END + BEGIN, BEGIN + END + END]) {
    assert.throws(() => replaceScope(source, generated), /markers/);
  }
});

test('incomplete policy cannot yield apparently valid instructions', () => {
  assert.throws(() => renderScope({}), /Incomplete/);
  const altered = structuredClone(policy);
  altered.currentPresentation.onlyWhenEvidenced = false;
  assert.throws(() => renderScope(altered), /Incomplete/);
});
