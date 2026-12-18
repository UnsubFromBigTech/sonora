import { useEffect, useRef, useState } from 'react';
import { DownloadSimpleIcon } from '@phosphor-icons/react';
import { desktop } from '../lib/desktop';

const eventName = 'sonora:download';
const key = 'sonora:server';
export function openServer(id = '') {
  window.dispatchEvent(new CustomEvent(eventName, {detail:id}));
}
export function ServerDownloads() {
  return <div className="mx-5 my-4 flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-surface-2 p-4">
    <div><h2 className="font-semibold">My Downloads</h2><p className="text-sm text-fg-2">Choose Download on a song to save it through your Sonora server.</p></div>
    <button type="button" onClick={()=>openServer()} className="flex items-center gap-2 rounded-full bg-accent px-4 py-2 text-sm font-semibold text-accent-ink"><DownloadSimpleIcon size={18}/>Open downloads</button>
  </div>;
}
export function ServerDialog(){
  const ref=useRef<HTMLDialogElement>(null);
  const [id,setId]=useState('');
  const [address,setAddress]=useState('');
  const [error,setError]=useState('');
  useEffect(()=>{
    if(!desktop)return;
    function show(e:Event){setId((e as CustomEvent<string>).detail);setError('');setAddress(localStorage.getItem(key) || '');ref.current?.showModal();}
    window.addEventListener(eventName,show);
    return ()=>window.removeEventListener(eventName,show);
  },[]);
  if(!desktop)return null;
  return <dialog ref={ref} className="m-auto w-[min(420px,92vw)] rounded-2xl bg-surface-2 p-6 text-fg shadow-xl backdrop:bg-black/60">
    <form className="grid gap-4" onSubmit={e=>{
      e.preventDefault();
      try {
        const url=new URL(address.trim());
        if(url.protocol!=='https:' || url.username || url.password || url.pathname!=='/' || url.search || url.hash)throw Error();
        localStorage.setItem(key,url.origin);
        url.pathname='/library';url.searchParams.set('downloads',id || 'open');
        window.open(url.href,'_blank','noopener,noreferrer');ref.current?.close();
      } catch {setError('Enter only the HTTPS server address, without a path or login details.');}
    }}>
      <h2 className="text-xl font-semibold">{id?'Download song':'My Downloads'}</h2>
      <p className="text-sm text-fg-2">{id?'Confirm this song in your browser to save it on the server. Then choose Save to this device for a local MP3.':'Open your private download list in your browser.'} Requires a running Sonora server.</p>
      <label className="grid gap-2 text-sm">Sonora server address<input required type="url" placeholder="https://music.example.com" className="rounded-lg bg-surface-3 p-3" value={address} onChange={e=>setAddress(e.target.value)}/></label>
      {error && <p role="alert" className="text-sm text-danger">{error}</p>}
      <div className="flex justify-end gap-4"><button type="button" onClick={()=>ref.current?.close()}>Cancel</button><button className="rounded-full bg-accent px-4 py-2 font-semibold text-accent-ink">Open in browser</button></div>
    </form>
  </dialog>;
}
