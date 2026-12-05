import { randomBytes } from 'node:crypto';
import { mkdir, readdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { env } from '../env.js';

const LOGO_DIR = join(env.DATA_DIR, 'branding');
const LOGO_PREFIX = 'logo.';
const ALLOWED = new Map([
  ['png', 'image/png'],
  ['jpg', 'image/jpeg'],
  ['jpeg', 'image/jpeg'],
  ['webp', 'image/webp'],
  ['gif', 'image/gif'],
]);

export const MAX_LOGO_BYTES = 2 * 1024 * 1024;

export interface LogoImage {
  data: Buffer;
  mime: string;
}

export interface SavedLogo {
  url: string;
  mime: string;
  size: number;
}

export function detectLogoType(data: Buffer): { ext: string; mime: string } | null {
  if (data.length < 12) return null;
  if (data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return { ext: 'png', mime: 'image/png' };
  }
  if (data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) {
    return { ext: 'jpg', mime: 'image/jpeg' };
  }
  if (data.toString('ascii', 0, 4) === 'RIFF' && data.toString('ascii', 8, 12) === 'WEBP') {
    return { ext: 'webp', mime: 'image/webp' };
  }
  if (data.toString('ascii', 0, 6) === 'GIF87a' || data.toString('ascii', 0, 6) === 'GIF89a') {
    return { ext: 'gif', mime: 'image/gif' };
  }
  return null;
}

async function logoFiles(): Promise<string[]> {
  try {
    const entries = await readdir(LOGO_DIR);
    return entries.filter((name) => /^logo\.(png|jpe?g|webp|gif)$/i.test(name));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw err;
  }
}

export async function saveLogo(data: Buffer): Promise<SavedLogo> {
  if (!data.length) throw new Error('The logo file is empty');
  if (data.length > MAX_LOGO_BYTES) throw new Error('The logo must be 2 MB or smaller');
  const type = detectLogoType(data);
  if (!type) throw new Error('Use a PNG, JPEG, WebP or GIF image');
  await mkdir(LOGO_DIR, { recursive: true, mode: 0o750 });
  const filename = `${LOGO_PREFIX}${type.ext}`;
  const target = join(LOGO_DIR, filename);
  const temporary = join(LOGO_DIR, `.${filename}.${randomBytes(6).toString('hex')}`);
  await writeFile(temporary, data, { mode: 0o644 });
  await rename(temporary, target);
  for (const old of await logoFiles()) {
    if (old !== filename) await unlink(join(LOGO_DIR, old)).catch(() => undefined);
  }
  return { url: `/api/v1/public/branding/logo?v=${Date.now()}`, mime: type.mime, size: data.length };
}

export async function removeLogo(): Promise<boolean> {
  let removed = false;
  for (const name of await logoFiles()) {
    await unlink(join(LOGO_DIR, name)).catch(() => undefined);
    removed = true;
  }
  return removed;
}

export async function readLogo(): Promise<LogoImage | null> {
  for (const name of await logoFiles()) {
    const ext = name.split('.').pop()?.toLowerCase() ?? '';
    const mime = ALLOWED.get(ext);
    if (!mime) continue;
    try {
      const data = await readFile(join(LOGO_DIR, name));
      const detected = detectLogoType(data);
      if (!detected) continue;
      return { data, mime: detected.mime };
    } catch {
      // A removed or unreadable file should behave like a missing logo.
    }
  }
  return null;
}
