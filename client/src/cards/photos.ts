// Card photos in the browser: shrink the camera's picture before anything is
// sent, then keep it on the server ("img:<id>") or, in a browser-only page, in
// this device's IndexedDB ("idb:<uuid>").

import { useEffect, useState } from 'react';
import { api } from '../lib/api.ts';
import { STANDALONE } from '../lib/env.ts';
import { DEVICE_PHOTO_REF } from '../../../shared/changes-file.ts';

/** Long edge sent to Claude (larger photos are scaled down by the API anyway). */
const FULL_EDGE = 1568;
const THUMB_EDGE = 480;

export interface PreparedPhoto {
  full: Blob;
  thumb: Blob;
  /** For showing it right away. */
  preview: string;
}

type Drawable = CanvasImageSource & { width: number; height: number };

async function decode(file: Blob): Promise<{ image: Drawable; done: () => void }> {
  // Browsers turn the photo upright from its EXIF orientation in both paths.
  if (typeof createImageBitmap === 'function') {
    try {
      const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' } as ImageBitmapOptions);
      return { image: bmp, done: () => bmp.close() };
    } catch {
      /* fall back to an <img> (older Safari, HEIC in some browsers) */
    }
  }
  const url = URL.createObjectURL(file);
  const img = new Image();
  img.src = url;
  try {
    await img.decode();
  } catch {
    URL.revokeObjectURL(url);
    throw new Error('photo_unreadable');
  }
  return { image: Object.assign(img, { width: img.naturalWidth, height: img.naturalHeight }), done: () => URL.revokeObjectURL(url) };
}

function draw(image: Drawable, edge: number, quality: number): Promise<Blob> {
  const scale = Math.min(1, edge / Math.max(image.width, image.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(image.width * scale));
  canvas.height = Math.max(1, Math.round(image.height * scale));
  const ctx = canvas.getContext('2d');
  if (!ctx) return Promise.reject(new Error('photo_unreadable'));
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('photo_unreadable'))), 'image/jpeg', quality));
}

/** A photo from the camera or gallery, resized to a JPEG for reading and a small one for lists. */
export async function preparePhoto(file: Blob): Promise<PreparedPhoto> {
  const { image, done } = await decode(file);
  try {
    const full = await draw(image, FULL_EDGE, 0.85);
    const thumb = await draw(image, THUMB_EDGE, 0.75);
    return { full, thumb, preview: URL.createObjectURL(thumb) };
  } finally {
    done();
  }
}

// ---------- This device's photos (browser-only pages) ----------

const DB_NAME = 'joosons-photos';
const STORE = 'photos';

function idb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idbRun<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await idb();
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const req = fn(tx.objectStore(STORE));
    tx.oncomplete = () => resolve(req.result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  }).finally(() => db.close());
}

const randomId = () => {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  return [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
};

/** Keeps a photo and returns its reference. */
export async function storePhoto(blob: Blob): Promise<string> {
  if (!STANDALONE) return (await api.upload<{ ref: string }>('/images', blob)).ref;
  const id = randomId();
  await idbRun('readwrite', (s) => s.put(blob, id));
  return `idb:${id}`;
}

async function devicePhoto(ref: string): Promise<Blob | null> {
  try {
    return ((await idbRun('readonly', (s) => s.get(ref.slice(4)))) as Blob | undefined) ?? null;
  } catch {
    return null;
  }
}

/** Removes photos kept in this device (server photos go with their card). */
export async function forgetPhotos(refs: (string | null | undefined)[]): Promise<void> {
  for (const ref of refs) {
    if (ref?.startsWith('idb:')) await idbRun('readwrite', (s) => s.delete(ref.slice(4))).catch(() => {});
  }
}

const serverUrl = (ref: string) => (/^img:\d+$/.test(ref) ? `api/images/${ref.slice(4)}` : null);
const urls = new Map<string, string>();

/** A URL to show a photo; null while loading or when it is not on this device. */
export function usePhotoUrl(ref: string | null | undefined): string | null | 'missing' {
  const [url, setUrl] = useState<string | null | 'missing'>(() => (ref ? (serverUrl(ref) ?? urls.get(ref) ?? null) : 'missing'));
  useEffect(() => {
    if (!ref) return void setUrl('missing');
    const direct = serverUrl(ref) ?? urls.get(ref);
    if (direct) return void setUrl(direct);
    let live = true;
    void devicePhoto(ref).then((blob) => {
      if (!live) return;
      if (!blob) return setUrl('missing');
      const u = URL.createObjectURL(blob);
      urls.set(ref, u);
      setUrl(u);
    });
    return () => {
      live = false;
    };
  }, [ref]);
  return url;
}

async function photoBlob(ref: string): Promise<Blob | null> {
  const direct = serverUrl(ref);
  if (direct) {
    const res = await fetch(direct);
    return res.ok ? res.blob() : null;
  }
  return devicePhoto(ref);
}

export function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).replace(/^data:[^,]*,/, ''));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
}

/** A photo for Claude: base64 and its type. */
export async function photoForReading(ref: string): Promise<{ media_type: 'image/jpeg' | 'image/png' | 'image/webp'; data: string } | null> {
  const blob = await photoBlob(ref);
  if (!blob) return null;
  const type = blob.type === 'image/png' || blob.type === 'image/webp' ? blob.type : 'image/jpeg';
  return { media_type: type, data: await blobToBase64(blob) };
}

const PHOTO_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);

/**
 * Keeps photos moved from another browser-only page in this device, under their
 * original references ("idb:<id>"), so the imported cards find them. Returns how many were kept.
 */
export async function saveImportedPhotos(images: Record<string, { mime: string; data: string }>): Promise<number> {
  let kept = 0;
  for (const [ref, img] of Object.entries(images)) {
    if (!DEVICE_PHOTO_REF.test(ref) || typeof img?.data !== 'string') continue;
    try {
      const bytes = Uint8Array.from(atob(img.data), (ch) => ch.charCodeAt(0));
      const blob = new Blob([bytes], { type: PHOTO_TYPES.has(img.mime) ? img.mime : 'image/jpeg' });
      await idbRun('readwrite', (s) => s.put(blob, ref.slice(4)));
      kept++;
    } catch {
      /* left out: its card shows that the photo is missing */
    }
  }
  return kept;
}

/** Device photos referenced by saved changes, for moving them to a server. */
export async function devicePhotosFor(refs: Iterable<string>): Promise<Record<string, { mime: string; data: string }>> {
  const out: Record<string, { mime: string; data: string }> = {};
  for (const ref of new Set(refs)) {
    if (!ref.startsWith('idb:')) continue;
    const blob = await devicePhoto(ref);
    if (blob) out[ref] = { mime: blob.type || 'image/jpeg', data: await blobToBase64(blob) };
  }
  return out;
}
