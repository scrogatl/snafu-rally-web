// SPDX-License-Identifier: GPL-3.0-or-later
// Photos in R2 (SPEC 5.8): keys, upload checks, serving, copy, delete.
//
// One private bucket. Prefixes:
//   claims/r<rider id>/<client_id>.<ext>   rider claim photos
//   claims/staff/<uuid>.<ext>              photos staff added to a claim
//   scout/<CODE>/<client_id>.<ext>         scouter candidates
//   bonus/<CODE>/<uuid>.<ext>              reference photos (public through /photos/ref/<key>)
// Nothing lists the bucket. Keys are only ever learned from rows the caller may read.
import type { Env } from './env';
import type { Ctx } from './context';
import { RuleError } from './errors';

export const MAX_PHOTO_BYTES = 10 * 1024 * 1024;
export const PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif'];

export const EXT_RE = /^[0-9A-Za-z]{1,5}$/;
export const NAME_RE = /^[0-9A-Za-z_-]+$/;
export const CODE_RE = /^([A-Z]{4}|[A-Z]{3}[0-9])$/;

export const MSG_NOT_PHOTO = 'That file is not a photo.';
export const MSG_TOO_BIG = 'Photos must be under 10 MB.';
export const MSG_PHOTO_NOT_FOUND = 'Photo not found.';

// Does the file start the way its type says it should?
export function sniffOk(type: string, b: Uint8Array): boolean {
  const ascii = (from: number, to: number) => String.fromCharCode(...b.subarray(from, to));
  switch (type) {
    case 'image/jpeg':
      return b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
    case 'image/png':
      return b.length >= 8 && [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((v, i) => b[i] === v);
    case 'image/webp':
      return b.length >= 12 && ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP';
    case 'image/heic':
    case 'image/heif': {
      // ISO box: size (4 bytes), 'ftyp', major brand, minor version, then compatible brands.
      if (b.length < 12 || ascii(4, 8) !== 'ftyp') return false;
      const brands = ['heic', 'heix', 'heim', 'heis', 'hevc', 'hevx', 'heif', 'mif1', 'msf1'];
      if (brands.includes(ascii(8, 12))) return true;
      const size = ((b[0] << 24) | (b[1] << 16) | (b[2] << 8) | b[3]) >>> 0;
      const end = Math.min(size, b.length);
      for (let i = 16; i + 4 <= end; i += 4) if (brands.includes(ascii(i, i + 4))) return true;
      return false;
    }
  }
  return false;
}

// Reads and checks an upload body: size, declared type, first bytes.
export async function readPhoto(ctx: Ctx): Promise<{ bytes: ArrayBuffer; type: string }> {
  const declared = Number(ctx.req.headers.get('Content-Length') || 0);
  if (declared > MAX_PHOTO_BYTES) throw new RuleError(413, MSG_TOO_BIG);
  const type = (ctx.req.headers.get('Content-Type') || '').split(';')[0].trim().toLowerCase();
  const bytes = await ctx.req.arrayBuffer();
  if (bytes.byteLength > MAX_PHOTO_BYTES) throw new RuleError(413, MSG_TOO_BIG);
  if (bytes.byteLength === 0 || !PHOTO_TYPES.includes(type) || !sniffOk(type, new Uint8Array(bytes, 0, Math.min(64, bytes.byteLength)))) {
    throw new RuleError(400, MSG_NOT_PHOTO);
  }
  return { bytes, type };
}

// Writes a photo unless the key already exists (a retry never overwrites). Returns the key.
export async function putOnce(env: Env, key: string, photo: { bytes: ArrayBuffer; type: string }): Promise<string> {
  if (!(await env.PHOTOS.head(key))) {
    await env.PHOTOS.put(key, photo.bytes, { httpMetadata: { contentType: photo.type } });
  }
  return key;
}

export async function put(env: Env, key: string, photo: { bytes: ArrayBuffer; type: string }): Promise<void> {
  await env.PHOTOS.put(key, photo.bytes, { httpMetadata: { contentType: photo.type } });
}

export async function exists(env: Env, key: string | null | undefined): Promise<boolean> {
  if (!key) return false;
  return (await env.PHOTOS.head(key)) !== null;
}

export async function remove(env: Env, key: string | null | undefined): Promise<void> {
  if (key) await env.PHOTOS.delete(key);
}

// Copies an object to a new key (candidate approval). Returns false if the source is missing.
export async function copy(env: Env, from: string, to: string): Promise<boolean> {
  const obj = await env.PHOTOS.get(from);
  if (!obj) return false;
  await env.PHOTOS.put(to, obj.body, { httpMetadata: obj.httpMetadata });
  return true;
}

// Streams a photo with its stored type. Missing -> 404 'Photo not found.'
export async function serve(env: Env, key: string, kind: 'private' | 'public'): Promise<Response> {
  const obj = await env.PHOTOS.get(key);
  if (!obj) throw new RuleError(404, MSG_PHOTO_NOT_FOUND);
  const type = obj.httpMetadata?.contentType;
  return new Response(obj.body, {
    headers: {
      'Content-Type': type && PHOTO_TYPES.includes(type) ? type : 'application/octet-stream',
      'X-Content-Type-Options': 'nosniff',
      'Content-Disposition': 'inline',
      'Cache-Control': kind === 'public' ? 'public, max-age=31536000, immutable' : 'private, max-age=3600',
      ETag: obj.httpEtag,
    },
  });
}

// The extension of a key ('jpg' when it has none we accept).
export function extOf(key: string): string {
  const m = /\.([0-9A-Za-z]{1,5})$/.exec(key);
  return m ? m[1].toLowerCase() : 'jpg';
}

export const refUrl = (key: string | null | undefined) => (key ? `/photos/ref/${key}` : null);
export const staffPhotoUrl = (key: string | null | undefined) =>
  key ? `/api/staff/photo?path=${encodeURIComponent(key)}` : null;
