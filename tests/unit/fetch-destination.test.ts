import { test } from 'node:test';
import assert from 'node:assert/strict';
import { publicDestination } from '../../src/mcp/fetch-destination.js';

test('rechaza entradas locales o no HTTP sin resolver ni incluir la URL en el error', async () => {
  let queries = 0;
  for (const url of [
    'http://localhost./',
    'http://local.localhost/',
    'http://svc.local',
    'http://host',
    'http://127.1',
    'http://10.1.2.3',
    'http://100.64.0.1',
    'http://169.254.1.1',
    'http://192.168.1.1',
    'http://172.16.0.1',
    'https://[::1]/',
    'https://[::ffff:127.0.0.1]/',
    'https://[fc00::1]/',
    'https://[fe80::1]/',
    'https://[2001:db8::1]/',
    'ftp://name.test',
    'https://a:b@site.example/',
    'file:///x',
    'bad',
  ]) {
    await assert.rejects(
      publicDestination(url + '?secret', async () => {
        queries++;
        return ['8.8.8.8'];
      }),
      (e) => e instanceof Error && !e.message.includes('secret'),
    );
  }
  assert.equal(queries, 0);
});
test('comprueba todas las respuestas DNS, las direcciones públicas y el fallo de resolución', async () => {
  const url = 'https://example.org/page';
  for (const answers of [
    [],
    ['8.8.8.8', '172.31.1.1'],
    ['invalid'],
    ['::'],
    ['ff02::1'],
    ['2002::1'],
  ]) {
    await assert.rejects(publicDestination(url, async () => answers));
  }
  await assert.rejects(
    publicDestination(url, async () => {
      throw Error('offline');
    }),
  );
  assert.equal(
    await publicDestination(url + '#local', async () => ['8.8.8.8', '2606:4700:4700::1111']),
    url,
  );
  assert.equal(await publicDestination('https://8.8.8.8/'), 'https://8.8.8.8/');
});
