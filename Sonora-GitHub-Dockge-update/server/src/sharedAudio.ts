import { lstat, access } from 'node:fs/promises';
import { constants } from 'node:fs';
import { join } from 'node:path';

/** Only final, readable, nonempty regular files qualify. Never enqueue on playback. */
export async function sharedAudio(id: string): Promise<string | null> {
  const root = process.env.SONORA_AUDIO_DIR;
  if (!root || !/^[A-Za-z0-9_-]{11}$/.test(id)) return null;
  const file = join(root, `${id}.mp3`);
  try {
    const info = await lstat(file);
    if (!info.isFile() || !info.size) return null;
    await access(file, constants.R_OK);
    return file;
  } catch { return null; }
}

import type { FastifyRequest, FastifyReply } from 'fastify';
import { serveFile } from './stream.js';

export async function playAudio(req: FastifyRequest, reply: FastifyReply, id: string, fallback: () => unknown) {
  const file = await sharedAudio(id);
  if (file) return serveFile(req, reply, file, 'audio/mpeg');
  return fallback();
}
