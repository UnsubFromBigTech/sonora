import { useEffect, useState } from 'react';
import { desktop } from '../lib/desktop';
import { openServer } from './ServerDownload';

async function request(path: string, body?: object) {
  const response = await fetch('/api/vault/' + path, body ? {
    method: 'POST', headers: {'X-Sonora':'1','Content-Type':'application/json'}, body: JSON.stringify(body),
  } : {});
  if (!response.ok) {
    const reason = await response.json().catch(() => null);
    throw Error(response.status === 401 ? 'Sign in again.' :
      typeof reason === 'string' ? reason : reason?.error || 'Download service returned HTTP ' + response.status);
  }
  if (!response.headers.get('content-type')?.includes('application/json')) throw Error('The download gateway is missing. Check the Sonora stack.');
  return response.json();
}
export async function queueSong(id: string) {
  if(desktop){openServer(id);return;}
  try {
    const result = await request('add?id=' + encodeURIComponent(id), {});
    window.alert((result === 'Saved' ? 'Already on the server. Added to your downloads.' : 'Queued on the server.') + ' Open Library → My Downloads to save a copy on this device.');
  } catch (e) { window.alert('Could not queue this track. ' + (e instanceof Error ? e.message : 'Network unavailable.')); }
}
type SavedSong = {id:string; editable:boolean};
function Song({id,editable}: SavedSong) {
  const [tags,setTags] = useState<Record<string,string>>({});
  const [message,setMessage] = useState('');
  useEffect(()=>{request('tags?id='+id).then(setTags).catch(()=>setMessage('Tags unavailable. Refresh when processing finishes.'));},[id]);
  return <article className="border-b border-line py-4">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="min-w-0"><h3 className="truncate font-semibold">{tags.title || id}</h3><p className="text-sm text-fg-2">{tags.artist} {tags.album && ' · '+tags.album}</p></div>
      <a className="rounded-full bg-accent-soft px-4 py-2 text-sm font-medium text-accent-text" download href={'/api/vault/file?id='+id}>Save to this device</a>
    </div>
    {editable && Object.keys(tags).length>0 && <details className="mt-2 text-sm"><summary className="cursor-pointer text-accent-text">Edit shared tags</summary>
      <form className="my-3 grid gap-3 sm:grid-cols-2" onSubmit={async e=>{e.preventDefault();setMessage('Saving…');try {await request('tags?id='+id,tags);setMessage('Saved on server');}catch{setMessage('Could not save changes.')}}}>
        {Object.entries(tags).map(([k,v])=><label key={k} className="capitalize">{k}<input className="mt-1 block w-full rounded-lg bg-surface-3 p-2" maxLength={500} value={v} onChange={e=>setTags({...tags,[k]:e.target.value})}/></label>)}
        <button className="rounded-lg bg-accent p-2 font-semibold text-accent-ink">Save tags</button>
      </form></details>}
    <p role="status" className="text-sm text-fg-2">{message}</p>
  </article>;
}
export default function Downloads(){
  const linked=new URLSearchParams(location.search).get('downloads');
  const [pending,setPending]=useState(linked && /^[a-zA-Z0-9_-]{11}$/.test(linked)?linked:'');
  const [ids,setIds]=useState<SavedSong[]>([]);
  const [status,setStatus]=useState('');
  async function refresh(){setStatus('Loading…');try{const list=await request('list');setIds(list);setStatus(list.length?'':'No finished downloads yet. Choose Download from a song’s menu.');}catch{setStatus('Download service unavailable.')}}
  return <details open={!!linked || undefined} className="mx-5 my-4 rounded-2xl bg-surface-2 p-4" onToggle={e=>{if(e.currentTarget.open)void refresh()}}>
    <summary className="cursor-pointer font-semibold">My Downloads</summary>
    {pending && <div className="my-3 flex flex-wrap items-center gap-4 text-sm"><a target="_blank" rel="noreferrer" className="underline" href={'https://www.youtube.com/watch?v='+pending}>Check song ({pending})</a><button className="rounded-full bg-accent px-4 py-2 font-semibold text-accent-ink" onClick={async()=>{await queueSong(pending);await refresh()}}>Save to My Downloads</button><button onClick={()=>setPending('')}>Dismiss</button></div>}
    <div className="mt-3 flex justify-between gap-2 text-sm"><span className="text-fg-2">Private list · Shared audio · MP3</span><button className="text-accent-text" onClick={refresh}>Refresh</button></div>
    <p role="status" className="mt-2 text-sm text-fg-2">{status}</p>{ids.map(song=><Song key={song.id} {...song}/>)}
  </details>;
}
