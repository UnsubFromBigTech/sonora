import { isIPv4 } from 'node:net';
import { link, mkdir, mkdtemp, rename, rm, writeFile, open } from 'node:fs/promises';
import { join } from 'node:path';

export function privateAddress(address = '') {
  address = address.replace(/^::ffff:/, '');
  if (address === '::1') return true;
  if (!isIPv4(address)) return false;
  const [a, b] = address.split('.').map(Number);
  return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

export function deployment(mode = 'production', origin) {
  if (!['local', 'production'].includes(mode)) throw Error('SONORA_MODE must be local or production');
  const url = URL.canParse(origin) ? new URL(origin) : null;
  if (!url || url.origin !== origin || url.origin === 'null')
    throw Error(
      'Set SONORA_ORIGIN to the exact browser origin, including the port, without a trailing slash',
    );
  const local = mode === 'local';
  if (local) {
    if (
      url.protocol !== 'http:' ||
      !(privateAddress(url.hostname) || ['localhost', '[::1]'].includes(url.hostname))
    )
      throw Error(
        'Local mode requires http:// with a private IPv4 or loopback host. Never forward this port publicly.',
      );
  } else if (url.protocol !== 'https:') throw Error('Production requires HTTPS in SONORA_ORIGIN');
  return { local, host: url.host, prefix: local ? `sonora_local_${url.port || '80'}_` : '__Host-' };
}

// Probe only freshly created temporary files. Never change ownership or permissions.
export async function verifyStorage(data = '/data', cache = '/cache', downloads = '/downloads') {
  const errors = [];
  for (const dir of [data, join(data, 'listeners'), cache, downloads]) {
    let temp;
    try {
      if (dir === join(data, 'listeners')) await mkdir(dir, { recursive: true });
      temp = await mkdtemp(join(dir, '.sonora-check-'));
      await writeFile(join(temp, 'new'), 'ok', { flag: 'wx' });
      await rename(join(temp, 'new'), join(temp, 'saved'));
      if (dir === downloads) await link(join(temp, 'saved'), join(temp, 'published'));
      if (dir === data) {
        for (const name of ['accounts.sqlite', 'selections.sqlite']) {
          try {
            const db = await open(join(dir, name), 'r+');
            await db.close();
          } catch (e) {
            if (e.code !== 'ENOENT') throw e;
          }
        }
      }
    } catch (e) {
      errors.push(`${dir}: ${e.syscall || 'access'} ${e.code || 'failed'} (${e.path || dir})`);
    } finally {
      if (temp)
        await rm(temp, { recursive: true, force: true }).catch((e) =>
          errors.push(`${dir}: cleanup ${e.code}`),
        );
    }
  }
  if (errors.length)
    throw Error(
      `Storage check failed for UID ${process.getuid?.() ?? '?'} GID ${process.getgid?.() ?? '?'}: ${errors.join('; ')}. Check the corresponding host mount, read/write mode, directory traversal, file creation, rename and deletion permissions. /downloads must support hard links. No permissions were changed.`,
    );
}
