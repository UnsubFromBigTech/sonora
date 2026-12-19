import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as wait } from 'node:timers/promises';
import { vault } from './vault.mjs';
import { quality } from './direct-download.mjs';

test('direct first, sanitized diagnostics, private activity, cache hit and MeTube fallback', async (t) => {
  const root = await mkdtemp('./primary-test-');
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 3 }));
  async function listen(s) {
    s.listen(0, '127.0.0.1');
    await once(s, 'listening');
    t.after(() => {
      s.closeAllConnections();
      s.close();
    });
    return 'http://127.0.0.1:' + s.address().port;
  }
  const audio = execFileSync('ffmpeg', [
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=330:duration=1',
    '-f',
    'mp3',
    'pipe:1',
  ]);
  const first = '12345678901',
    second = '12345678902';
  let direct = 0,
    metube = 0;
  assert.throws(() => quality('bogus'));
  assert.equal(quality(), '320');
  async function execute(tool, args) {
    if (args.length === 1) return { stdout: tool === 'yt-dlp' ? '2026.01.01' : 'tool v1' };
    assert.equal(tool, 'yt-dlp');
    assert.ok(args.includes('--no-playlist'));
    assert.ok(args.includes('192K'));
    direct++;
    if (args.at(-1).endsWith(second)) throw Error('sensitive detail');
    assert.equal(args.at(-1), 'https://www.youtube.com/watch?v=' + first);
    await writeFile(args[args.indexOf('--output') + 1].replace('%(ext)s', 'mp3'), audio);
  }
  const worker = await listen(
    createServer(async (req, res) => {
      if (req.url === '/version') return res.end('{"version":"local"}');
      if (req.url === '/add') {
        let body = '';
        for await (const chunk of req) body += chunk;
        assert.equal(JSON.parse(body).quality, '192');
        metube++;
        await writeFile(root + '/' + second + '.mp3', audio);
        return res.end('{"status":"ok"}');
      }
      res.end('{"queue":[],"done":[]}');
    }),
  );
  const base =
    (await listen(
      vault(root, worker, ':memory:', { direct: true, execute, quality: '192', interval: 15, timeout: 1000 }),
    )) + '/api/vault/';
  const call = (path, user = 'alice') =>
    fetch(base + path, {
      method: path.startsWith('add') ? 'POST' : 'GET',
      headers: { 'X-Sonora-Account': user, 'X-Sonora': '1' },
    });
  const activity = async (user) => (await call('activity', user)).json();
  const check = await (await call('diagnostics')).json();
  assert.equal(check.version, '2026.01.01');
  assert.equal(check.connected, true);
  assert.equal(check.quality, '192');
  assert.equal(direct, 0);
  async function download(id) {
    assert.equal((await call('add?id=' + id)).status, 202);
    for (let n = 0; n < 150; n++) {
      const reply = await call('status?id=' + id);
      assert.ok(reply.ok);
      if ((await reply.json()).stage === 'Ready') return;
      await wait(20);
    }
    assert.fail('Not ready');
  }
  await download(first);
  assert.equal(metube, 0);
  assert.equal(direct, 1);
  assert.equal((await activity())[0].source, 'yt-dlp');
  assert.deepEqual(await activity('bob'), []);
  assert.equal((await call('add?id=' + first, 'bob')).status, 200);
  assert.equal((await activity('bob'))[0].source, 'Server cache');
  assert.equal(direct, 1);
  await download(second);
  assert.equal(metube, 1);
  assert.equal(direct, 2);
  const rows = await activity();
  assert.equal(rows[0].source, 'MeTube');
  assert.match(rows[0].note, /yt-dlp/);
  assert.doesNotMatch(JSON.stringify(rows), /sensitive detail/);
  assert.equal((await activity('bob')).length, 1);
});
