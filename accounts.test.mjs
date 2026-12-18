import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { players, gateway } from './accounts.mjs';
import { vault } from './vault.mjs';

// Build the server bundle first. No external requests or permanent user data.
test('managed accounts, real player isolation, private vault and session revocation', async (t) => {
  const dir = await mkdtemp(resolve('account-test-'));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5 }));
  async function start(server) {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => {
      server.closeAllConnections();
      server.close();
    });
    return server.address().port;
  }
  const origin = 'https://sonora.test',
    initial = 'initial-test-only',
    password = 'new-password-test';
  let count = 0;
  const worker = await start(
    createServer(async (req, res) => {
      let body = '';
      for await (const chunk of req) body += chunk;
      const data = JSON.parse(body);
      count++;
      if (count === 1) {
        res.writeHead(400);
        return res.end();
      }
      if (count === 2 && data.format === 'mp3' && data.quality === 'best') return res.end('{"status":"ok"}');
      res.writeHead(503);
      res.end();
    }),
  );
  const vaultPort = await start(vault(dir, 'http://127.0.0.1:' + worker, ':memory:'));
  process.env.MUSIKE_WEB_DIST = resolve('web/dist');
  const player = players(dir, dir, new URL('./server/dist/server.mjs', import.meta.url));
  const base =
    'http://127.0.0.1:' +
    (await start(await gateway({ origin, initial, state: ':memory:', player, vaultPort })));
  async function call(path, cookie = '', body, expected = 200, from = origin) {
    const form = path.startsWith('/account');
    const r = await fetch(base + path, {
      redirect: 'manual',
      method: body ? 'POST' : 'GET',
      headers: {
        cookie,
        origin: from,
        'x-sonora-account': 'spoofed',
        'x-sonora': '1',
        'content-type': form ? 'application/x-www-form-urlencoded' : 'application/json',
      },
      body: body ? (form ? new URLSearchParams(body) : JSON.stringify(body)) : undefined,
    });
    assert.equal(r.status, expected, path + ' returned ' + r.status);
    return r;
  }
  async function sign(user) {
    const r = await call('/account/login', '', { user, current: initial }, 303);
    const cookie = r.headers.getSetCookie()[0];
    assert.match(cookie, /HttpOnly.*Secure.*SameSite=Strict/);
    return cookie.split(';')[0];
  }
  async function change(token) {
    const r = await call('/account/change', token, { current: initial, password, confirm: password }, 303);
    return r.headers.getSetCookie()[0].split(';')[0];
  }
  await call('/api/library', '', null, 401);
  await call('/account/create', '', { user: 'evil', password: initial }, 403);
  const first = await sign('admin');
  await call('/account/create', first, { user: 'alice', password: initial }, 403);
  const admin = await change(first);
  await call('/api/library', admin, null, 403);
  await call('/api/vault/list', admin, null, 403);
  await call('/account/create', admin, { user: 'alice', password: initial }, 403, 'https://other.test');
  for (const user of ['alice', 'bob']) await call('/account/create', admin, { user, password: initial }, 303);
  const temp = await sign('alice');
  await call('/api/library', temp, null, 403);
  await call('/account/change', temp, { current: initial, password: initial, confirm: initial }, 400);
  const a = await change(temp),
    b = await change(await sign('bob'));
  await call('/account/login', '', { user: 'alice', current: initial }, 401);
  await call('/api/library', temp, null, 401);
  await call('/account/create', a, { user: 'third', password: initial }, 403);
  const id = 'aBcd_1234-x';
  await call('/api/favorites', a, {
    tracks: [
      { id, title: 'One' },
      { id: 'zBcd_1234-x', title: 'Two' },
    ],
  });
  assert.equal((await (await call('/api/library', a)).json()).favorites.length, 2);
  assert.deepEqual((await (await call('/api/library', b)).json()).favorites, []);
  await call('/api/vault/add?id=' + id, a, {}, 202);
  assert.equal(count, 2);
  await writeFile(dir + '/' + id + '.mp3', 'audio');
  assert.equal((await (await call('/api/vault/list', a)).json()).length, 1);
  await call('/api/vault/file?id=' + id, b, null, 404);
  const bad = await call('/api/vault/add?id=zBcd_1234-x', a, {}, 502);
  assert.match(await bad.text(), /503/);
  await call('/account/reset', admin, { user: 'alice', password: initial }, 303);
  await call('/api/library', a, null, 401);
  await call('/api/library', await sign('alice'), null, 403);
  await call('/account/disable', admin, { user: 'bob' }, 303);
  await call('/api/library', b, null, 401);
  await call('/account/logout', admin, {}, 303);
  await call('/account/enable', admin, { user: 'bob' }, 403);
});
