import assert from 'node:assert/strict';
import test from 'node:test';
import { nativeWebNames, surfaceUrl, checkPublicPage } from '../../src/tools/native-surface-url.js';

const registry = [
  { dir: 'apps/academy-landing', url: 'http://127.0.0.1:5678' },
  { dir: 'apps/example', url: 'http://localhost:4567/ui/?start=1' },
];

test('corporate and Academy use the same registered port and distinct routes', () => {
  const root = surfaceUrl('corporate-web', registry);
  const landing = surfaceUrl('academy-landing', registry);
  assert.equal(root, 'http://127.0.0.1:5678/');
  assert.equal(landing, root + 'academy/');
  assert.equal(surfaceUrl('example', registry), 'http://127.0.0.1:4567/ui/?start=1');
  assert.throws(() => surfaceUrl('corporate-web', []));
});

test('a redirect or a fallback HTML response cannot pass as Academy', () => {
  const root = surfaceUrl('corporate-web', registry);
  const landing = surfaceUrl('academy-landing', registry);
  checkPublicPage('corporate-web', root, root, 'GentleVanguard — Software', 'corporate');
  checkPublicPage('academy-landing', landing, landing, 'GentleVanguard Academy — IA', 'academy');
  assert.throws(() =>
    checkPublicPage('academy-landing', landing, root, 'GentleVanguard Academy', 'academy'),
  );
  assert.throws(() =>
    checkPublicPage('academy-landing', landing, landing, 'GentleVanguard — Software', 'corporate'),
  );
  assert.throws(() =>
    checkPublicPage('corporate-web', root, root, 'GentleVanguard Academy', 'corporate'),
  );
});

test('new native surfaces enter both audits without including clients or pairing services', () => {
  assert.deepEqual(
    nativeWebNames([
      { scope: 'native', dir: 'apps/gv-next' },
      { scope: 'native', dir: 'apps/gv-deck' },
      { scope: 'client', dir: 'apps/client' },
    ]),
    ['command-center', 'corporate-web', 'gv-next'],
  );
  assert.throws(() => nativeWebNames([{ scope: 'native', dir: 'apps/../invalid' }]));
});
