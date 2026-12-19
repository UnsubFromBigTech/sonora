import { useEffect, useState } from 'react';

type Probe = {
  version: string | null;
  connected: boolean;
  quality: string;
  ffmpeg: boolean;
  ffprobe: boolean;
  fallback: boolean;
  checked: number;
};
type Activity = { track: string; requested: number; source: string; result: string; note: string };
async function read<T>(name: string, signal: AbortSignal): Promise<T> {
  const response = await fetch('/api/vault/' + name, { signal, cache: 'no-store' });
  if (!response.ok) throw Error('Download service unavailable');
  return response.json();
}
export function DownloadSettings() {
  const [open, setOpen] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [probe, setProbe] = useState<Probe | null>(null);
  const [busy, setBusy] = useState(false);
  const [rows, setRows] = useState<Activity[]>([]);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    const { signal } = controller;
    setBusy(true);
    setError('');
    read<Probe>('diagnostics', signal)
      .then((data) => {
        if (!signal.aborted) setProbe(data);
      })
      .catch(() => {
        if (!signal.aborted) setProbe(null);
      })
      .finally(() => {
        if (!signal.aborted) setBusy(false);
      });
    let timer: number | undefined;
    async function activity() {
      try {
        const data = await read<Activity[]>('activity', signal);
        if (!signal.aborted) {
          setRows(data);
          setError('');
        }
      } catch {
        if (!signal.aborted) setError('Activity unavailable. Try again.');
      } finally {
        if (!signal.aborted) timer = window.setTimeout(activity, 5000);
      }
    }
    void activity();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [open, refresh]);
  return (
    <details className="rounded-2xl bg-surface-2 p-4" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary className="cursor-pointer font-semibold">Downloads</summary>
      <div className="mt-3 grid gap-3 text-sm">
        <p className="text-fg-2">
          Server copy first, then yt-dlp. If needed, Sonora tries MeTube, a configured music folder and
          playback.
        </p>
        <dl className="grid grid-cols-[1fr_auto] gap-2">
          <dt>Primary downloader</dt>
          <dd>yt-dlp</dd>
          <dt>MP3 target</dt>
          <dd>{probe ? probe.quality + ' kbps' : '—'}</dd>
          <dt>yt-dlp version</dt>
          <dd>{probe?.version ?? 'Unavailable'}</dd>
          <dt>MeTube</dt>
          <dd>{probe ? (probe.connected ? 'Connected' : 'Unavailable') : '—'}</dd>
          <dt>FFmpeg / FFprobe</dt>
          <dd>
            {probe ? [probe.ffmpeg, probe.ffprobe].map((ok) => (ok ? 'Ready' : 'Missing')).join(' / ') : '—'}
          </dd>
          <dt>Automatic fallback</dt>
          <dd>{probe ? (probe.fallback ? 'Enabled' : 'Limited') : '—'}</dd>
        </dl>
        <button
          type="button"
          disabled={busy}
          onClick={() => setRefresh((v) => v + 1)}
          className="rounded-full bg-accent px-4 py-2 font-semibold text-accent-ink disabled:opacity-60"
        >
          {busy ? 'Checking…' : 'Test connection'}
        </button>
        <p role="status" className="text-xs text-fg-2">
          {busy
            ? 'Checking server tools…'
            : probe
              ? 'Checked at ' +
                new Date(probe.checked).toLocaleTimeString() +
                '. This does not test YouTube access.'
              : 'Could not check the download service.'}
        </p>
        <h3 className="font-semibold">My recent downloads</h3>
        {error ? (
          <p role="alert">{error}</p>
        ) : !rows.length ? (
          <p className="text-fg-2">No recent requests.</p>
        ) : (
          <ul className="max-h-64 overflow-y-auto">
            {rows.map((row) => (
              <li key={row.track} className="border-t border-line py-3">
                <div className="flex flex-wrap justify-between gap-1">
                  <a
                    className="underline"
                    href={'https://www.youtube.com/watch?v=' + row.track}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {row.track}
                  </a>
                  <span>{row.result}</span>
                </div>
                <p className="text-xs text-fg-2">
                  {row.source} · {new Date(row.requested).toLocaleString()}
                </p>
                {row.note && <p className="mt-1 text-xs">{row.note}</p>}
                {row.result === 'Ready' && (
                  <a className="text-accent-text" download href={'/api/vault/file?id=' + row.track}>
                    Save to this device
                  </a>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </details>
  );
}
