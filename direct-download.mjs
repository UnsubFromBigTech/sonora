import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, rm, link, lstat } from 'node:fs/promises';
import { join } from 'node:path';
const run = promisify(execFile);
export function quality(value = '320') {
  if (!['128', '192', '320'].includes(value)) throw Error('SONORA_MP3_KBPS must be 128, 192 or 320');
  return value;
}
export async function directDownload(root, id, job, options) {
  const dir = await mkdtemp(join(root, '.sonora-'));
  try {
    const args = [
      '--ignore-config',
      '--no-playlist',
      '--no-simulate',
      '--no-cache-dir',
      '--no-color',
      '--newline',
      '--progress',
      '--progress-template',
      'download:sonora:%(progress._percent_str)s',
      '--progress-template',
      'postprocess:converting',
      '--socket-timeout',
      '15',
      '--retries',
      '1',
      '--fragment-retries',
      '1',
      '--max-filesize',
      '256M',
      '--match-filter',
      '!is_live',
      '--format',
      'bestaudio/best',
      '--extract-audio',
      '--audio-format',
      'mp3',
      '--audio-quality',
      quality(options.quality) + 'K',
      '--embed-metadata',
      '--embed-thumbnail',
      '--output',
      join(dir, 'audio.%(ext)s'),
      '--',
      'https://www.youtube.com/watch?v=' + id,
    ];
    const task = (options.execute ?? run)('yt-dlp', args, {
      timeout: 300000,
      maxBuffer: 4 * 1024 * 1024,
      windowsHide: true,
    });
    task.child?.stdout?.on('data', (chunk) => {
      const text = String(chunk),
        percent = text.match(/sonora:\s*(\d+(?:\.\d+)?)%/);
      if (text.includes('converting')) job.stage = 'Converting';
      else if (percent) job.stage = 'yt-dlp · ' + Math.min(100, Math.floor(Number(percent[1]))) + '%';
    });
    await task;
    const output = join(dir, 'audio.mp3');
    const info = await lstat(output);
    if (!info.isFile() || !info.size || info.size > 256 * 1024 * 1024) throw Error('Invalid media');
    const { stdout } = await run(
      'ffprobe',
      [
        '-v',
        'error',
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
    if (stdout.trim() !== 'mp3') throw Error('No MP3 audio');
    try {
      await link(output, join(root, id + '.mp3'));
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

// Coalesce simultaneous requests; never return command output, worker URLs or other listeners' queue data.
export function diagnostics(worker, options) {
  let cached,
    until = 0;
  async function probe() {
    const tool = async (name, arg) => {
      try {
        const { stdout } = await (options.execute ?? run)(name, [arg], { timeout: 5000 });
        return stdout.trim().split('\n')[0].slice(0, 64) || null;
      } catch {
        return null;
      }
    };
    const metube = fetch(worker.replace(/\/+$/, '') + '/version', {
      signal: AbortSignal.timeout(5000),
      redirect: 'error',
    })
      .then(async (r) => r.ok && typeof (await r.json())?.version === 'string')
      .catch(() => false);
    const [version, ffmpeg, ffprobe, connected] = await Promise.all([
      tool('yt-dlp', '--version'),
      tool('ffmpeg', '-version'),
      tool('ffprobe', '-version'),
      metube,
    ]);
    return {
      version,
      ffmpeg: !!ffmpeg,
      ffprobe: !!ffprobe,
      connected,
      quality: quality(options.quality),
      checked: Date.now(),
      fallback: !!options.player,
    };
  }
  return () => {
    if (!cached || Date.now() > until) {
      until = Date.now() + 5000;
      cached = probe();
    }
    return cached;
  };
}
