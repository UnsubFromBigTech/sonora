import { createServer, request } from 'node:http';
import { fork } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { once } from 'node:events';
import { deployment, privateAddress, verifyStorage } from './deployment.mjs';
import { vault } from './vault.mjs';

const derive = promisify(scrypt);
const random = () => randomBytes(32).toString('hex');
async function hash(password, salt = random()) {
  const key = await derive(password, salt, 64, { N: 32768, r: 8, p: 3, maxmem: 67108864 });
  return salt + ':' + key.toString('hex');
}
async function matches(password, stored) {
  const candidate = await hash(password, stored.split(':')[0]);
  return timingSafeEqual(Buffer.from(candidate), Buffer.from(stored));
}
const validPassword = (p) => p && p.length >= 12 && p.length <= 256;
const username =
  '<label>Username<input name="user" required pattern="[a-z0-9_\\-]{1,64}" autocomplete="username"></label>';
const password = (label, current = false) =>
  `<label>${label}<input type="password" required minlength="12" maxlength="256" autocomplete="${current ? 'current' : 'new'}-password" name="${current ? 'current' : 'password'}"></label>`;
const form = (action, content, label) =>
  `<form action="/account/${action}" method="post">${content}<button>${label}</button></form>`;
const logout = form('logout', '', 'Sign out');
const page = (body) =>
  `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Sonora · Account</title><style>body{background:#141416;color:#fff;font:16px system-ui;margin:6vh auto;padding:20px;max-width:480px}h1,a{color:#ff627c}form{background:#202024;border-radius:16px;padding:18px;margin:14px 0}input,button{box-sizing:border-box;font:inherit;width:100%;border:0;border-radius:9px;padding:12px;margin:8px 0}input{background:#363639;color:white}button{background:#cf2043;color:white;font-weight:600;cursor:pointer}</style><h1>Sonora</h1>${body}</html>`;

// One private player per active listener: the upstream library and stats are process singletons.
export function players(data, cache, entry = new URL('./server.mjs', import.meta.url)) {
  const active = new Map();
  function stop(id) {
    active.get(id)?.child.kill();
  }
  function port(id) {
    if (active.has(id)) return active.get(id).ready;
    const env = {
      ...process.env,
      HOST: '127.0.0.1',
      PORT: '0',
      MUSIKE_DATA_DIR: join(data, id),
      MUSIKE_CACHE_DIR: join(cache, id),
    };
    delete env.SONORA_ADMIN_PASSWORD;
    delete env.SONORA_SETUP_TOKEN;
    const child = fork(entry, [], { env, execArgv: [] });
    const ready = new Promise((resolve, reject) => {
      const timer = setTimeout(() => child.kill(), 45000);
      child.once('message', (msg) => {
        if (Number.isInteger(msg.port) && msg.port > 0) {
          clearTimeout(timer);
          resolve(msg.port);
        }
      });
      const ended = () => {
        clearTimeout(timer);
        active.delete(id);
        reject(Error('Player unavailable'));
      };
      child.once('exit', ended);
      child.once('error', ended);
    });
    active.set(id, { child, ready });
    return ready;
  }
  return {
    port,
    stop,
    close() {
      for (const id of active.keys()) stop(id);
    },
  };
}

export async function gateway({ state, origin, mode, setupToken, initial, player, vaultPort }) {
  const { local, host, prefix } = deployment(mode, origin);
  const db = new DatabaseSync(state);
  db.exec(
    `CREATE TABLE IF NOT EXISTS accounts(id TEXT PRIMARY KEY, name TEXT UNIQUE, secret TEXT, mustChange INTEGER, disabled INTEGER DEFAULT 0)`,
  );
  const find = db.prepare('SELECT * FROM accounts WHERE name=?');
  const insert = db.prepare('INSERT INTO accounts(id,name,secret,mustChange) VALUES(?,?,?,1)');
  let setupKey;
  if (!find.get('admin')) {
    if (setupToken) {
      if (setupToken.length < 32 || setupToken.length > 256 || setupToken.trim() !== setupToken) {
        db.close();
        throw Error('Use a random SONORA_SETUP_TOKEN of 32–256 characters without surrounding spaces');
      }
      setupKey = Buffer.from(setupToken);
    } else if (validPassword(initial)) {
      // Compatibility with explicitly configured temporary admin passwords on older stacks.
      insert.run(randomUUID(), 'admin', await hash(initial));
    } else {
      db.close();
      throw Error(
        'First start: set a private random SONORA_SETUP_TOKEN (32–256 characters) in Dockge, then open /account',
      );
    }
  }
  let setupBusy = false,
    failures = 0,
    resetAt = 0;
  const dummy = await hash(random());
  const sessions = new Map(),
    attempts = new Map();
  const revoke = (id) => {
    for (const [token, s] of sessions) if (s.id === id) sessions.delete(token);
  };
  const cleanup = setInterval(() => {
    for (const [key, s] of sessions) if (s.until < Date.now()) sessions.delete(key);
    for (const [key, a] of attempts) if (a.until < Date.now()) attempts.delete(key);
    for (const { id } of db.prepare('SELECT id FROM accounts').all())
      if (![...sessions.values()].some((s) => s.id === id)) player.stop(id);
  }, 60000);
  cleanup.unref();
  let busy = 0;
  const server = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const html = (body, status = 200) => {
      res.writeHead(status, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy':
          "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'",
      });
      res.end(page((local ? '<p>Local HTTP · Unencrypted. Use only on a trusted network.</p>' : '') + body));
    };
    const fail = (code, msg) => {
      res.writeHead(code, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: msg }));
    };
    const redirect = (location) => {
      res.writeHead(303, { Location: location });
      res.end();
    };
    const error = (msg, code = 400) => html(`<p>${msg}</p><a href="/account">Back to account</a>`, code);
    try {
      if (!/^\/(?![\\/])/.test(req.url)) return fail(400, 'Invalid path');
      const url = new URL(req.url, origin),
        path = url.pathname;
      const read = req.method === 'GET' || req.method === 'HEAD';
      if (read && path === '/api/health') return res.end('{"ok":true}');
      if ((!read || req.headers.origin) && req.headers.origin !== origin) return fail(403, 'Origin mismatch');
      if (local && (req.headers.host !== host || !privateAddress(req.socket.remoteAddress)))
        return fail(403, 'Local access only. Use the exact SONORA_ORIGIN address and port.');
      const token = req.headers.cookie
        ?.split(';')
        .map((x) => x.trim())
        .find((x) => x.startsWith(prefix + 'sonora='))
        ?.split('=')[1];
      const session = sessions.get(token);
      const user = session && session.until > Date.now() ? find.get(session.name) : null;
      const admin = user?.name === 'admin';
      function issue(u) {
        sessions.delete(token);
        const key = random();
        if (u) sessions.set(key, { id: u.id, name: u.name, until: Date.now() + 43200000 });
        const attrs = `; Path=/; ${local ? '' : 'Secure; '}SameSite=Strict; Max-Age=${u ? 43200 : 0}`;
        res.setHeader('Set-Cookie', [
          `${prefix}sonora=${u ? key : ''}; HttpOnly${attrs}`,
          `${prefix}listener=${u ? u.id : ''}${attrs}`,
        ]);
        res.setHeader('Clear-Site-Data', '"cache", "storage"');
      }
      if (path === '/account' || path.startsWith('/account/')) {
        if (read) {
          if (setupKey)
            return html(
              '<h2>Create administrator</h2><p>Use the one-time setup token from Dockge. Your username will be <strong>admin</strong>.</p>' +
                form(
                  'setup',
                  '<label>Setup token<input name="setup" type="password" autocomplete="off" required minlength="32" maxlength="256"></label>' +
                    password('New administrator password · 12 characters minimum') +
                    '<label>Confirm password<input name="confirm" type="password" autocomplete="new-password" required></label>',
                  'Create administrator',
                ),
            );
          if (!user)
            return html('<h2>Sign in</h2>' + form('login', username + password('Password', true), 'Sign in'));
          const change = form(
            'change',
            password('Current password', true) +
              password('New password · 12 characters minimum') +
              '<label>Confirm new password<input type="password" name="confirm" required autocomplete="new-password"></label>',
            'Change password',
          );
          if (user.mustChange) return html('<h2>Set a new password to continue</h2>' + change + logout);
          if (!admin) return html(`<h2>${user.name}</h2><a href="/">Return to music</a>${logout}${change}`);
          let body =
            '<h2>Manage users</h2>' +
            form('create', username + password('Temporary password · 12 characters minimum'), 'Create user');
          for (const u of db
            .prepare("SELECT name,disabled,mustChange FROM accounts WHERE name!='admin' ORDER BY name")
            .all()) {
            const field = `<input type="hidden" name="user" value="${u.name}">`;
            body +=
              `<h3>${u.name} · ${u.disabled ? 'Disabled' : u.mustChange ? 'Password change required' : 'Active'}</h3>` +
              form(u.disabled ? 'enable' : 'disable', field, u.disabled ? 'Enable' : 'Disable') +
              form('reset', field + password('New temporary password'), 'Reset password');
          }
          return html(body + logout + change);
        }
        if (
          req.method !== 'POST' ||
          !req.headers['content-type']?.startsWith('application/x-www-form-urlencoded')
        )
          return fail(415, 'Form required');
        let raw = '';
        req.setEncoding('utf8');
        for await (const chunk of req) {
          raw += chunk;
          if (raw.length > 8192) return fail(413, 'Too large');
        }
        const fields = new URLSearchParams(raw),
          name = fields.get('user')?.trim().toLowerCase(),
          pwd = fields.get('password'),
          current = fields.get('current') || '';
        if (path === '/account/setup') {
          if (!setupKey || find.get('admin')) return error('Setup already completed.', 409);
          if (Date.now() >= resetAt) {
            failures = 0;
            resetAt = Date.now() + 300000;
          }
          if (setupBusy || failures >= 8) return error('Please try again later.', 429);
          const supplied = Buffer.from(fields.get('setup') || '');
          if (supplied.length !== setupKey.length || !timingSafeEqual(supplied, setupKey)) {
            failures++;
            return error('Invalid setup token.', 403);
          }
          if (!validPassword(pwd) || pwd !== fields.get('confirm') || pwd === fields.get('setup'))
            return error(
              'Choose a password different from the setup token, 12–256 characters, and confirm it.',
            );
          setupBusy = true;
          try {
            const secret = await hash(pwd);
            db.prepare('INSERT INTO accounts(id,name,secret,mustChange) VALUES(?,?,?,0)').run(
              randomUUID(),
              'admin',
              secret,
            );
            setupKey.fill(0);
            setupKey = undefined;
            issue(find.get('admin'));
            return redirect('/account');
          } finally {
            setupBusy = false;
          }
        }
        if (setupKey) return error('Complete administrator setup first.', 403);
        if (path === '/account/logout') {
          issue(null);
          return redirect('/account');
        }
        if (path === '/account/login' || path === '/account/change') {
          const target = path.endsWith('/login') ? name : user?.name;
          if (!target || !/^[a-z0-9_-]{1,64}$/.test(target)) return error('Invalid credentials', 401);
          const rate = attempts.get(target) ?? { until: Date.now() + 300000, count: 0 };
          if (busy >= 4 || rate.count >= 8 || attempts.size > 5000)
            return error('Too many attempts. Try again later.', 429);
          rate.count++;
          attempts.set(target, rate);
          busy++;
          try {
            const row = find.get(target);
            if (!(await matches(current, row?.secret ?? dummy)) || !row || row.disabled)
              return error('Invalid credentials', 401);
            let secret;
            if (path.endsWith('/change')) {
              if (!validPassword(pwd) || pwd === current || pwd !== fields.get('confirm'))
                return error('Use a different password of 12–256 characters and confirm it.');
              secret = await hash(pwd);
            }
            const latest = find.get(target);
            if (latest.disabled || latest.secret !== row.secret || (secret && !sessions.has(token)))
              return error('Sign in again.', 401);
            if (secret) {
              db.prepare('UPDATE accounts SET secret=?,mustChange=0 WHERE id=?').run(secret, row.id);
              revoke(row.id);
            }
            attempts.delete(target);
            issue(row);
            return redirect(row.name === 'admin' || (!secret && row.mustChange) ? '/account' : '/');
          } finally {
            busy--;
          }
        }
        if (!admin || user.mustChange || !sessions.has(token)) return fail(403, 'Admin required');
        if (!name || name === 'admin' || !/^[a-z0-9_-]{1,64}$/.test(name))
          return error('Invalid username. Use lowercase letters, numbers, underscores or hyphens.');
        const action = path.slice(9),
          target = find.get(name);
        if (action === 'create' || action === 'reset') {
          if (!validPassword(pwd)) return error('Use 12–256 characters.');
          const secret = await hash(pwd);
          if (!sessions.has(token)) return fail(401, 'Sign in again');
          if (action === 'create') {
            if (find.get(name)) return error('Username already exists.', 409);
            insert.run(randomUUID(), name, secret);
          } else if (target)
            db.prepare('UPDATE accounts SET secret=?,mustChange=1 WHERE id=?').run(secret, target.id);
          else return error('Unknown user');
        } else if (target && ['disable', 'enable'].includes(action))
          db.prepare('UPDATE accounts SET disabled=? WHERE id=?').run(
            Number(action === 'disable'),
            target.id,
          );
        else return error('Unknown action');
        if (target) {
          revoke(target.id);
          player.stop(target.id);
          attempts.delete(name);
        }
        return redirect('/account');
      }
      if (!user || user.disabled || user.mustChange || admin) {
        if (read && !path.startsWith('/api/')) return redirect('/account');
        return fail(user ? 403 : 401, 'Listener sign-in required');
      }
      const isVault = path.startsWith('/api/vault/');
      const port = isVault ? vaultPort : await player.port(user.id);
      if (!sessions.has(token)) return fail(401, 'Sign in again');
      const headers = { 'x-sonora-account': user.id };
      for (const k of ['content-type', 'range', 'accept', 'accept-language', 'x-sonora', 'x-musike-lang'])
        if (req.headers[k]) headers[k] = req.headers[k];
      const upstream = request(
        { host: '127.0.0.1', port, method: req.method, path: path + url.search, headers },
        (r) => {
          delete r.headers['set-cookie'];
          delete r.headers['cache-control'];
          res.writeHead(r.statusCode, r.headers);
          r.on('error', () => res.destroy());
          r.pipe(res);
        },
      );
      upstream.on('error', () => (res.headersSent ? res.destroy() : fail(502, 'Service unavailable')));
      res.on('close', () => upstream.destroy());
      req.pipe(upstream);
    } catch {
      if (!res.headersSent) fail(503, 'Service unavailable');
      else res.destroy();
    }
  });
  server.on('close', () => {
    clearInterval(cleanup);
    player.close();
    db.close();
  });
  return server;
}
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { local } = deployment(process.env.SONORA_MODE, process.env.SONORA_ORIGIN);
  if (local) console.warn('Local HTTP mode: unencrypted. Restrict access to your trusted LAN.');
  await verifyStorage();
  const player = players('/data/listeners', '/cache');
  const media = vault('/downloads', process.env.METUBE_URL, '/data/selections.sqlite', {
    player,
    library: process.env.SONORA_FALLBACK_DIR,
    direct: true,
    quality: process.env.SONORA_MP3_KBPS,
  });
  media.listen(0, '127.0.0.1');
  await once(media, 'listening');
  const app = await gateway({
    state: '/data/accounts.sqlite',
    origin: process.env.SONORA_ORIGIN,
    mode: process.env.SONORA_MODE,
    setupToken: process.env.SONORA_SETUP_TOKEN,
    initial: process.env.SONORA_ADMIN_PASSWORD,
    player,
    vaultPort: media.address().port,
  });
  delete process.env.SONORA_ADMIN_PASSWORD;
  delete process.env.SONORA_SETUP_TOKEN;
  app.listen(4180, '0.0.0.0');
}
