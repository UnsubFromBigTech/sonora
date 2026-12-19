import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { request } from 'node:http';
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, rm, readdir, writeFile, readFile } from 'node:fs/promises';
import { gateway } from './accounts.mjs';
import { deployment, privateAddress, verifyStorage } from './deployment.mjs';

test('production by default; local requires explicit private HTTP origin', () => {
  assert.equal(deployment(undefined, 'https://music.test').local, false);
  for (const url of [
    'http://192.168.1.20:4180',
    'http://localhost:4180',
    'http://10.2.0.1',
    'http://172.31.0.1',
  ]) {
    assert.throws(() => deployment(undefined, url));
    assert.equal(deployment('local', url).local, true);
  }
  for (const url of [
    'http://example.org',
    'http://172.32.0.1',
    'http://0.0.0.0',
    'http://192.168.1.1/path',
    'http://192.168.1.1/',
    'http://user@10.0.0.2',
    'https://example.org',
  ])
    assert.throws(() => deployment('local', url));
  assert.throws(() => deployment('typo', 'https://music.test'));
  assert.equal(privateAddress('::ffff:192.168.2.1'), true);
  assert.equal(privateAddress('203.0.113.10'), false);
});

test('local setup is token protected, single-use, survives restart and keeps admin out of music', async (t) => {
  const dir = await mkdtemp('./setup-test-');
  t.after(async () => {
    if (server?.listening) await new Promise(resolve => server.close(resolve));
    await rm(dir, { recursive: true, force: true, maxRetries: 5 });
  });
  const origin = 'http://192.168.1.20:4180',
    host = new URL(origin).host;
  const args = { origin, mode: 'local', state: dir + '/accounts.sqlite', player: { stop() {}, close() {} } };
  await assert.rejects(gateway(args), /SONORA_SETUP_TOKEN/);
  await assert.rejects(gateway({ ...args, setupToken: 'short' }), /SONORA_SETUP_TOKEN/);
  const setup = randomUUID(),
    password = randomUUID();
  let server;
  async function start(options) {
    server = await gateway(options);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
  }
  await start({ ...args, setupToken: setup });
  function call(path, body, cookie = '', from = origin, hostname = host) {
    return new Promise((resolve, reject) => {
      const req = request(
        {
          host: '127.0.0.1',
          port: server.address().port,
          path,
          method: body ? 'POST' : 'GET',
          headers: {
            host: hostname,
            cookie,
            origin: from,
            'content-type': 'application/x-www-form-urlencoded',
          },
        },
        (res) => {
          let text = '';
          res.on('data', (b) => (text += b));
          res.on('end', () => resolve({ status: res.statusCode, text, cookies: res.headers['set-cookie'] }));
        },
      );
      req.on('error', reject);
      req.end(body ? new URLSearchParams(body).toString() : undefined);
    });
  }
  const form = { setup, password, confirm: password };
  const page = await call('/account');
  assert.match(page.text, /Create administrator/);
  assert.ok(!page.text.includes(setup));
  assert.equal((await call('/account', null, '', origin, 'other.test')).status, 403);
  assert.equal((await call('/account/setup', form, '', 'https://other.test')).status, 403);
  assert.equal((await call('/account/setup', { ...form, setup: 'invalid' })).status, 403);
  assert.equal((await call('/account/setup', { ...form, confirm: 'invalid' })).status, 400);
  const created = await call('/account/setup', form);
  assert.equal(created.status, 303);
  const cookie = created.cookies[0];
  assert.match(cookie, /^sonora_local_4180_sonora=.*HttpOnly.*SameSite=Strict/);
  assert.doesNotMatch(cookie, /Secure|__Host-/);
  const session = cookie.split(';')[0];
  assert.match((await call('/account', null, session)).text, /Manage users/);
  assert.equal((await call('/api/library', null, session)).status, 403);
  assert.equal((await call('/account/setup', form)).status, 409);
  await new Promise((resolve) => server.close(resolve));
  await start(args);
  assert.match((await call('/account')).text, /Sign in/);
  assert.equal((await call('/account/setup', form)).status, 409);
  assert.equal((await call('/account/login', { user: 'admin', current: password })).status, 303);
});

test('storage probes clean up and identify the affected mount without touching library data', async (t) => {
  const root = await mkdtemp('./mount-test-');
  t.after(() => rm(root, { recursive: true, force: true }));
  const paths = ['data', 'cache', 'downloads'].map((p) => root + '/' + p);
  for (const p of paths) await mkdir(p);
  const old = paths[0] + '/library.json';
  await writeFile(old, 'untouched');
  await verifyStorage(...paths);
  assert.deepEqual(await readdir(paths[2]), []);
  assert.deepEqual(await readdir(paths[1]), []);
  await assert.rejects(verifyStorage(paths[0], root + '/missing', paths[2]), /Storage check failed.*missing/);
  assert.equal(await readFile(old, 'utf8'), 'untouched');
});
