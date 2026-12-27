// Photos kept by the server (business cards). Each is stored once in SQLite and
// referred to as "img:<id>" by the records that use it. The browser-only build
// keeps its photos in the device instead ("idb:<uuid>"), so nothing here runs there.

import type { Db } from './schema.ts';

export type ImageMime = 'image/jpeg' | 'image/png' | 'image/webp';

/** Largest photo accepted (bytes). Phones send ~150-500 KB after resizing in the browser. */
export const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

/** The real type of an upload from its first bytes; anything else is refused. */
export function sniffImage(buf: Uint8Array): ImageMime | null {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 && buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a) {
    return 'image/png';
  }
  const ascii = (from: number, to: number) => String.fromCharCode(...buf.subarray(from, to));
  if (buf.length >= 12 && ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'image/webp';
  return null;
}

export function putImage(db: Db, data: Uint8Array, mime: ImageMime, now: string): number {
  const res = db.prepare('INSERT INTO images (mime, bytes, data, created_at) VALUES (?, ?, ?, ?)').run(mime, data.length, data, now);
  return Number(res.lastInsertRowid);
}

export function getImage(db: Db, id: number): { mime: ImageMime; data: Uint8Array } | null {
  const row = db.prepare('SELECT mime, data FROM images WHERE id = ?').get(id) as { mime: ImageMime; data: Uint8Array } | undefined;
  return row ?? null;
}

/** "img:12" -> 12 (null for anything that is not a server image). */
export function imageId(ref: string | null | undefined): number | null {
  const m = /^img:(\d+)$/.exec(ref ?? '');
  return m ? Number(m[1]) : null;
}

/** Deletes the server photos among `refs` (device photos are left to the browser). */
export function deleteImageRefs(db: Db, refs: (string | null | undefined)[]): void {
  const ids = refs.map(imageId).filter((n): n is number => n !== null);
  if (ids.length) db.prepare(`DELETE FROM images WHERE id IN (${ids.map(() => '?').join(',')})`).run(...ids);
}
