import http from 'node:http';
import {diagnostics,quality} from './direct-download.mjs';
import {tracker} from './download-jobs.mjs';
import { DatabaseSync } from 'node:sqlite';
import {rename,rm,lstat,open} from 'node:fs/promises';
import {constants} from 'node:fs';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {randomUUID} from 'node:crypto';
import {pathToFileURL} from 'node:url';
const run=promisify(execFile);
const valid=id=>typeof id==='string' && /^[a-zA-Z0-9_-]{11}$/.test(id);
const fields=['title','artist','album','genre','date','track'];
export function vault(root='/downloads', worker='http://metube:8081', state='/data/selections.sqlite', options=null) {
  const db=new DatabaseSync(state);
  db.exec('CREATE TABLE IF NOT EXISTS saves(account TEXT, track TEXT, PRIMARY KEY(account,track)); CREATE TABLE IF NOT EXISTS owners(track TEXT PRIMARY KEY, account TEXT)');
  const selected=db.prepare('SELECT 1 FROM saves WHERE account=? AND track=?');
  const owner=db.prepare('SELECT 1 FROM owners WHERE account=? AND track=?');
  const ready=async id=>{try{const s=await lstat(`${root}/${id}.mp3`);return s.isFile() && s.size>0}catch{return false}};
  const bitrate=quality(options?.quality);
  const check=options?.direct?diagnostics(worker,options):null;
  db.exec('CREATE TABLE IF NOT EXISTS downloads(account TEXT,track TEXT,requested INTEGER,source TEXT,result TEXT,note TEXT,PRIMARY KEY(account,track))');
  const record=db.prepare('INSERT OR REPLACE INTO downloads VALUES(?,?,?,?,?,?)');
  const finished=db.prepare('UPDATE downloads SET source=?,result=?,note=? WHERE account=? AND track=?');
  const recent=db.prepare('SELECT track,requested,source,result,note FROM downloads WHERE account=? ORDER BY requested DESC LIMIT 20');
  const jobs=options?tracker(root,worker,ready,{...options,finished(id,job){
    if(!db.isOpen)return;
    for(const listener of job.listeners)finished.run(job.source,job.error?'Failed':'Ready',[job.note,job.error].filter(Boolean).join(' '),listener,id);
  }}):null;
  const complete=async id=>!jobs?.busy(id)&&await ready(id);
  const enqueue=async id=>{
                const payload={url:'https://www.youtube.com/watch?v='+id,download_type:'audio',quality:bitrate,format:'mp3',audio_tags:'with_cover',auto_start:true};
                const send=body=>fetch(worker.replace(/\/+$/,'')+'/add',{
                  method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(60000)
                });
                let r=await send(payload);
                // Older MeTube versions expect the legacy audio quality selector.
                if(r.status===400){await r.body?.cancel();r=await send({url:payload.url,quality:'best',format:'mp3',auto_start:true})}
                if(!r.ok)throw Error('MeTube HTTP '+r.status);
                const result=await r.json();
                if(result.status!=='ok')throw Error('MeTube rejected this track. Check availability and the MeTube log.');
  };
  const editing=new Set(), pending=new Map();
  const server=http.createServer(async(req,res)=>{
    res.setHeader('Cache-Control','private, no-store');
    const reply=(status,data)=>{res.writeHead(status,{'Content-Type':'application/json'});res.end(JSON.stringify(data))};
    try {
      const url=new URL(req.url,'http://vault');
      const route=url.pathname;
      const account=req.headers['x-sonora-account'];
      if(typeof account!=='string'||!/^[a-z0-9_-]{1,64}$/.test(account))return reply(401,'Authentication required');
      if(req.method==='GET' && route==='/api/vault/list'){
        const rows=db.prepare('SELECT track FROM saves WHERE account=? ORDER BY rowid DESC').all(account);
        const list=[];
        for(const {track} of rows)if(await complete(track))list.push({id:track,editable:!!owner.get(account,track)});
        return reply(200,list);
      }
      if(check&&req.method==='GET'&&route==='/api/vault/diagnostics')return reply(200,await check());
      if(check&&req.method==='GET'&&route==='/api/vault/activity'){
        const rows=recent.all(account);
        for(const row of rows){
          if(row.result!=='Pending')continue;
          const job=jobs.status(row.track);
          if(job?.listeners.has(account)){row.result=job.stage;row.source=job.source;row.note=job.note??''}
          else row.result=await complete(row.track)?'Ready':'Interrupted';
        }
        return reply(200,rows);
      }
      const id=url.searchParams.get('id');
      if(!valid(id))return reply(400,'Invalid track');
      const file=`${root}/${id}.mp3`;
      if(req.method==='GET' && route==='/api/vault/status'){
        if(!selected.get(account,id))return reply(404,'Not found');
        if(await complete(id))return reply(200,{stage:'Ready'});
        const job=jobs?.status(id);
        if(job?.error)return reply(502,job.error);
        if(jobs&&!job)return reply(409,'Download interrupted. Please retry.');
        return reply(200,{stage:job?.stage??'Queued'});
      }
      if(req.method==='POST'){
        if(req.headers['x-sonora']!=='1')return reply(403,'Missing action header');
        if(route==='/api/vault/add'){
          const available=await complete(id);
          if(!available&&jobs){
            if(!jobs.start(id,account,()=>enqueue(id)))return reply(429,'Download queue full. Try again shortly.');
          }else if(!available){
            let job=pending.get(id);
            if(!job || job.until<Date.now()){
              const promise=enqueue(id);
              job={promise,until:Date.now()+300000};pending.set(id,job);
              const expiry=setTimeout(()=>{if(pending.get(id)===job)pending.delete(id)},300000);expiry.unref();
            }
            try{await job.promise}catch(e){
              if(pending.get(id)===job)pending.delete(id);
              const timeout=e.name==='TimeoutError';
              const message=timeout?'MeTube timed out. Check its queue before retrying.':
                e.message?.startsWith('MeTube ')?e.message:
                e instanceof SyntaxError?'Unexpected MeTube response. Check the worker URL.':
                'Cannot reach MeTube. Check its container, network and METUBE_URL.';
              console.warn('Queue failed:',message,e.cause?.code??'');
              return reply(timeout?504:502,message);
            }
          }
          if(check)record.run(account,id,Date.now(),available?'Server cache':'yt-dlp',available?'Ready':'Pending','');
          db.prepare('INSERT OR IGNORE INTO owners VALUES(?,?)').run(id,account);
          db.prepare('INSERT OR IGNORE INTO saves VALUES(?,?)').run(account,id);
          return reply(available?200:202,available?'Saved':'Queued');
        }
      }
      if(!selected.get(account,id) || !(await complete(id)))return reply(404,'Not found');
      if(req.method==='POST' && !owner.get(account,id))return reply(403,'Shared tags are read-only');
      if(req.method==='GET' && route==='/api/vault/file'){
        const handle=await open(file,constants.O_RDONLY | constants.O_NOFOLLOW);
        res.writeHead(200,{'Content-Type':'audio/mpeg','Content-Disposition':`attachment; filename="${id}.mp3"`});
        const stream=handle.createReadStream();stream.on('error',()=>res.destroy());res.on('close',()=>stream.destroy());return stream.pipe(res);
      }
      if(route==='/api/vault/tags' && req.method==='GET'){
        const {stdout}=await run('ffprobe',['-v','error','-show_entries','format_tags','-of','json',file]);
        const tags=JSON.parse(stdout).format.tags??{};
        return reply(200,Object.fromEntries(fields.map(k=>[k,tags[k]??''])));
      }
      if(route==='/api/vault/tags' && req.method==='POST'){
        let body='';req.setEncoding('utf8');for await(const chunk of req){body+=chunk;if(body.length>8192)return reply(413,'Too large')}
        const tags=JSON.parse(body);
        if(!fields.every(k=>typeof tags[k]==='string' && tags[k].length<=500 && !tags[k].includes('\0')))return reply(400,'Invalid tags');
        if(editing.has(id))return reply(409,'Busy');editing.add(id);
        const temp=`${root}/.${randomUUID()}.mp3`;
        try {
          await run('ffmpeg',['-nostdin','-v','error','-i',file,'-map','0','-c','copy','-map_metadata','0',...fields.flatMap(k=>['-metadata',`${k}=${tags[k]}`]),temp],{timeout:120000});
          await rename(temp,file);return reply(200,'Saved');
        } finally {editing.delete(id);await rm(temp,{force:true})}
      }
      reply(404,'Not found');
    } catch(e){if(!res.headersSent)reply(e.code==='ENOENT'?404:502,'Unable to complete request');else res.destroy()}
  });
  server.on('close',()=>db.close());
  return server;
}
if(import.meta.url===pathToFileURL(process.argv[1]).href)vault().listen(4190,'0.0.0.0');
