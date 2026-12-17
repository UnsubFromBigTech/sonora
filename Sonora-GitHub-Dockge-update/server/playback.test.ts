import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import Fastify from 'fastify';
import { playAudio } from './src/sharedAudio.js';

test('server MP3 wins across players, supports seeking, missing audio stays on Musike', async t => {
  const dir = await mkdtemp('./sonora-audio-');
  process.env.SONORA_AUDIO_DIR = dir;
  t.after(async () => {delete process.env.SONORA_AUDIO_DIR; await rm(dir,{recursive:true,force:true});});
  const id='aBcd_1234-x';
  let upstream=0;
  function player(){
    const app=Fastify();
    app.get('/audio',(req,reply)=>playAudio(req,reply,id,()=>{upstream++;return reply.send('Musike')}));
    t.after(()=>app.close());return app;
  }
  const alice=player(), bob=player();
  assert.equal((await bob.inject('/audio')).body,'Musike');
  await writeFile(`${dir}/${id}.mp3.part`,'incomplete');
  assert.equal((await bob.inject('/audio')).body,'Musike');
  await writeFile(`${dir}/${id}.mp3`,'0123456789');
  assert.equal((await alice.inject('/audio')).body,'0123456789');
  const stream=await bob.inject({url:'/audio',headers:{range:'bytes=2-5'}});
  assert.equal(stream.statusCode,206);assert.equal(stream.body,'2345');
  assert.equal(stream.headers['content-type'],'audio/mpeg');
  assert.equal(stream.headers['content-disposition'],undefined);
  assert.equal(upstream,2);
  await rm(`${dir}/${id}.mp3`);
  assert.equal((await bob.inject('/audio')).body,'Musike');
});
