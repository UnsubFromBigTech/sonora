import { directDownload } from './direct-download.mjs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createWriteStream } from 'node:fs';
import { lstat, link, rm, copyFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { setTimeout as wait } from 'node:timers/promises';
const run = promisify(execFile);
const maxBytes = 256 * 1024 * 1024;

// The browser never supplies a file path, playback host or alternate URL.
async function recover(root, id, account, options, job) {
  const tmp = `${root}/.${randomUUID()}`;
  const output = tmp + '.mp3';
  try {
    let copied = false;
    if (options.library) {
      const source = `${options.library}/${id}.mp3`;
      const s = await lstat(source).catch(() => null);
      if (s?.isFile() && s.size > 0 && s.size <= maxBytes) {
        job.source = 'Alternate library';
        job.stage = 'Using alternate library';
        await copyFile(source, output);
        copied = true;
      }
    }
    if (!copied) {
      if (!options.player) throw Error('No alternate source');
      job.source = 'Sonora playback';
      job.stage = 'Trying Sonora playback';
      const port = await options.player.port(account);
      const signal = AbortSignal.timeout(120000);
      const response = await fetch(`http://127.0.0.1:${port}/api/stream/${id}/audio`, {
        signal,
        redirect: 'error',
      });
      const size = Number(response.headers.get('content-length'));
      if (
        response.status !== 200 ||
        response.headers.has('content-range') ||
        !response.body ||
        size > maxBytes ||
        !response.headers.get('content-type')?.startsWith('audio/')
      ) {
        await response.body?.cancel();
        throw Error('Playback unavailable or incomplete');
      }
      await pipeline(
        response.body,
        async function* (chunks) {
          let total = 0;
          for await (const chunk of chunks) {
            total += chunk.length;
            if (total > maxBytes) throw Error('Audio too large');
            yield chunk;
          }
          if (!total || (size && total !== size)) throw Error('Incomplete audio');
        },
        createWriteStream(tmp, { flags: 'wx' }),
        { signal },
      );
      job.stage = 'Converting';
      // Non-seekable WAV encoders leave the RIFF chunk length unspecified. The HTTP read above is bounded.
      const validation = response.headers.get('content-type').startsWith('audio/wav')
        ? ['-err_detect', 'explode']
        : ['-xerror'];
      await run(
        'ffmpeg',
        [
          '-nostdin',
          '-v',
          'error',
          ...validation,
          '-protocol_whitelist',
          'file',
          '-format_whitelist',
          'mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,mp3,ogg,aac,wav',
          '-i',
          tmp,
          '-map',
          '0:a:0',
          '-c:a',
          'libmp3lame',
          '-b:a',
          (options.quality ?? '320') + 'k',
          '-fs',
          String(maxBytes),
          output,
        ],
        { timeout: 180000 },
      );
    }
    const final = await lstat(output);
    if (!final.size || final.size >= maxBytes) throw Error('Invalid size');
    const { stdout } = await run(
      'ffprobe',
      [
        '-v',
        'error',
        '-f',
        'mp3',
        '-select_streams',
        'a:0',
        '-show_entries',
        'stream=codec_name',
        '-of',
        'csv=p=0',
        output,
      ],
      { timeout: 10000 },
    );
    if (stdout.trim() !== 'mp3') throw Error('Not an MP3');
    // Never replace a file that MeTube completed concurrently.
    try {
      await link(output, `${root}/${id}.mp3`);
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
    }
  } finally {
    await Promise.all([tmp, output].map((p) => rm(p, { force: true })));
  }
}

export function tracker(root, worker, ready, options) {
  const jobs = new Map();
  let snapshot,
    expires = 0;
  function history() {
    if (Date.now() >= expires) {
      expires = Date.now() + (options.interval ?? 3000);
      snapshot = fetch(worker.replace(/\/+$/, '') + '/history', { signal: AbortSignal.timeout(5000) })
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null);
    }
    return snapshot;
  }
  async function monitor(job, id, account, enqueue) {
    if (options.direct) {
      job.source = 'yt-dlp';
      job.stage = 'Starting yt-dlp';
      try {
        await directDownload(root, id, job, options);
        if (await ready(id)) return;
        throw Error('Missing output');
      } catch (e) {
        job.note = e.killed
          ? 'yt-dlp timed out.'
          : e.code === 'ENOENT' && e.syscall?.includes('spawn')
            ? 'Download tool unavailable.'
            : 'yt-dlp could not produce an MP3.';
      }
    }
    job.source = 'MeTube';
    job.stage = 'Trying MeTube';
    try {
      await enqueue();
      const end = Date.now() + (options.timeout ?? 600000);
      let missing = 0;
      while (Date.now() < end) {
        await wait(options.interval ?? 3000);
        const all = await history();
        const match = (x) => x?.id === id || x?.url === 'https://www.youtube.com/watch?v=' + id;
        const active = [...(all?.queue ?? []), ...(all?.pending ?? [])].find(match);
        const finished = all?.done?.find(match);
        if (active) {
          job.stage =
            active.status === 'postprocessing'
              ? 'Converting'
              : active.status === 'downloading'
                ? 'Downloading'
                : 'Queued';
          if (job.stage === 'Downloading' && Number.isFinite(active.percent))
            job.stage += ' ' + Math.min(100, Math.max(0, Math.floor(active.percent))) + '%';
          missing = 0;
          continue;
        }
        if (await ready(id)) return;
        if (finished?.status === 'error' || finished?.status === 'failed' || (++missing >= 10 && all)) break;
      }
      if (await ready(id)) return;
    } catch (e) {
      console.warn('MeTube did not complete:', e.name);
    }
    job.note = ((job.note ?? '') + ' MeTube did not finish.').trim();
    await recover(root, id, account, options, job);
    if (!(await ready(id))) throw Error('No completed file');
  }
  return {
    busy: (id) => jobs.has(id) && !jobs.get(id).error,
    status: (id) => jobs.get(id),
    start(id, account, enqueue) {
      const existing = jobs.get(id);
      if (existing && !existing.error) {
        existing.listeners.add(account);
        return true;
      }
      if ([...jobs.values()].filter((j) => !j.error).length >= 8) return false;
      const job = { stage: 'Queued', listeners: new Set([account]) };
      jobs.set(id, job);
      monitor(job, id, account, enqueue).then(
        () => {
          jobs.delete(id);
          options.finished?.(id, job);
        },
        (e) => {
          console.warn('Fallback failed:', e.code ?? e.name);
          job.error = 'No source could finish this track.';
          options.finished?.(id, job);
          const timer = setTimeout(() => {
            if (jobs.get(id) === job) jobs.delete(id);
          }, 300000);
          timer.unref();
        },
      );
      return true;
    },
  };
}
