import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, writeFile, mkdir, rm } from 'node:fs/promises';
import { setTimeout as wait } from 'node:timers/promises';
import { vault } from './vault.mjs';

test('worker history, playback conversion, alternate library, private delivery and retry', async (t) => {
  const root = await mkdtemp('./jobs-test-');
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 3 }));
  const library = root + '/alt';
  await mkdir(library);
  async function start(server) {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => {
      server.closeAllConnections();
      server.close();
    });
    return server.address().port;
  }
  const wav = execFileSync('ffmpeg', [
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=330:duration=1',
    '-f',
    'wav',
    'pipe:1',
  ]);
  let adds = 0,
    plays = 0,
    mode = 'error',
    id = 'abCde_12345',
    progress = 0;
  const worker = await start(
    createServer(async (req, res) => {
      if (req.url === '/add') {
        adds++;
        req.resume();
        if (mode === 'offline') res.writeHead(503);
        return res.end('{"status":"ok"}');
      }
      if (mode === 'success' && progress++ === 0)
        return res.end(JSON.stringify({ queue: [{ id, status: 'downloading', percent: 56 }] }));
      if (mode === 'success')
        await writeFile(root + '/' + id + '.mp3', await readFile(library + '/abCde_12346.mp3'));
      res.end(JSON.stringify({ done: [{ id, status: mode }] }));
    }),
  );
  const port = await start(
    createServer((req, res) => {
      plays++;
      if (mode === 'offline') {
        res.writeHead(403);
        return res.end();
      }
      res.setHeader('Content-Type', 'audio/wav');
      res.end(wav);
    }),
  );
  const server = vault(root, 'http://127.0.0.1:' + worker, ':memory:', {
    player: { port: async () => port },
    library,
    interval: 40,
    timeout: 3000,
  });
  const base = 'http://127.0.0.1:' + (await start(server)) + '/api/vault/';
  const call = (path, user = 'alice') =>
    fetch(base + path + '?id=' + id, {
      method: path === 'add' ? 'POST' : 'GET',
      headers: { 'X-Sonora': '1', 'X-Sonora-Account': user },
    });
  const until = async (expected) => {
    for (let i = 0; i < 300; i++) {
      const r = await call('status');
      const data = await r.json();
      if (data.stage === expected || r.status === expected) return;
      if (!r.ok) assert.fail(String(data));
      await wait(10);
    }
    assert.fail('Timed out waiting for ' + expected);
  };
  assert.equal((await call('add')).status, 202);
  await call('add');
  assert.equal((await call('status', 'bob')).status, 404);
  await until('Ready');
  assert.equal(adds, 1);
  assert.equal(plays, 1);
  assert.equal((await call('file', 'bob')).status, 404);
  const audio = Buffer.from(await (await call('file')).arrayBuffer());
  assert.ok(audio.length > 10000);
  assert.equal((await call('add', 'bob')).status, 200);
  assert.equal(adds, 1);
  id = 'abCde_12346';
  mode = 'offline';
  await writeFile(library + '/' + id + '.mp3', audio);
  await call('add');
  await until('Ready');
  assert.equal(plays, 1);
  assert.deepEqual(Buffer.from(await (await call('file')).arrayBuffer()), audio);
  id = 'abCde_12347';
  await call('add');
  await until(502);
  assert.equal((await call('file')).status, 404);
  mode = 'success';
  await call('add');
  await until('Downloading 56%');
  await until('Ready');
  assert.equal(plays, 2);
});
