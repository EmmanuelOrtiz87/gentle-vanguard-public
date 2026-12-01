import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { loadSweepTargets, overflowPx, type RegistryApp } from './visual-sweep.ts';

const REGISTRY = {
  apps: [
    {
      id: 'cms',
      name: 'Content Studio',
      url: 'http://127.0.0.1:5175',
      ports: [5175],
      scope: 'native',
    },
    {
      id: 'kairos-agenda',
      name: 'Kairós',
      url: 'http://127.0.0.1:4195',
      ports: [4195],
      scope: 'client',
    },
  ] as RegistryApp[],
};

describe('loadSweepTargets', () => {
  it('scope native filtra las apps de cliente y agrega command-center', () => {
    const targets = loadSweepTargets(REGISTRY, 'native');
    assert.deepEqual(
      targets.map((t) => t.id),
      ['cms', 'command-center'],
    );
    assert.match(targets[1].url, /^http:\/\/127\.0\.0\.1:\d+$/);
  });

  it('scope all incluye cliente + command-center', () => {
    const targets = loadSweepTargets(REGISTRY, 'all');
    assert.deepEqual(
      targets.map((t) => t.id),
      ['cms', 'kairos-agenda', 'command-center'],
    );
  });

  it('subset por id filtra y falla si el id no existe', () => {
    assert.deepEqual(
      loadSweepTargets(REGISTRY, 'all', ['cms']).map((t) => t.id),
      ['cms'],
    );
    assert.throws(() => loadSweepTargets(REGISTRY, 'all', ['cms', 'no-existe']), /sin target/);
  });
});

describe('overflowPx', () => {
  it('sin overflow → 0', () => {
    assert.equal(overflowPx(1440, 1440), 0);
    assert.equal(overflowPx(300, 390), 0);
  });
  it('overflow → px positivos', () => {
    assert.equal(overflowPx(425, 390), 35);
  });
});
