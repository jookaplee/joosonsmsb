// Moves the work saved in a browser-only page (GitHub Pages or claude.ai) onto
// this server. Those pages keep a journal of every change made on top of the
// starting data; the export file carries that journal (and any card photos
// kept in the device). Here the starting data is loaded again as of the page's
// date and the changes are replayed in order, which reproduces the same records.

import { HttpError } from './http.ts';
import { createRouter } from './routes.ts';
import type { Db } from './schema.ts';
import type { StartingData } from './dataset.ts';
import { MAX_IMAGE_BYTES, putImage, sniffImage } from './images-store.ts';

export interface ExportedChange {
  ts: number;
  method: string;
  path: string;
  today: string;
  body: unknown;
}

/** The file "Export saved changes" downloads from a browser-only page. */
export interface ChangesFile {
  app: 'joosonsmsb';
  kind: 'changes';
  version: 1;
  base: string;
  anchor: string;
  epoch: string;
  exported_at: string;
  changes: ExportedChange[];
  /** Card photos kept in that device, by their "idb:" reference: base64 JPEG/PNG/WebP. */
  images?: Record<string, { mime: string; data: string }>;
}

export interface ImportResult {
  applied: number;
  failed: number;
  images: number;
  errors: string[];
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const METHODS = new Set(['POST', 'PATCH', 'PUT', 'DELETE']);

function check(file: unknown): ChangesFile {
  const f = file as Partial<ChangesFile> | null;
  const bad = (why: string) => new HttpError(400, `Not an export of saved changes: ${why}`, undefined, 'bad_export');
  if (!f || typeof f !== 'object' || f.app !== 'joosonsmsb' || f.kind !== 'changes' || f.version !== 1) throw bad('unknown file');
  if (typeof f.base !== 'string' || typeof f.epoch !== 'string' || !DATE.test(String(f.anchor))) throw bad('missing base or date');
  if (!Array.isArray(f.changes) || f.changes.length > 100_000) throw bad('no list of changes');
  for (const c of f.changes) {
    if (!c || typeof c !== 'object' || !METHODS.has(String(c.method)) || typeof c.path !== 'string' || !c.path.startsWith('/') || !DATE.test(String(c.today))) {
      throw bad('a change is malformed');
    }
  }
  return f as ChangesFile;
}

/** Replaces "idb:..." photo references in a change body with the server's own. */
function remap(v: unknown, refs: Map<string, string>): unknown {
  if (typeof v === 'string') return refs.get(v) ?? v;
  if (Array.isArray(v)) return v.map((x) => remap(x, refs));
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, remap(x, refs)]));
  return v;
}

const split = (pathAndQuery: string) => {
  const url = new URL(pathAndQuery, 'http://local');
  const query: Record<string, string> = {};
  url.searchParams.forEach((v, k) => {
    query[k] = v;
  });
  return { path: url.pathname, query };
};

/**
 * Replaces this server's data with the page's: its starting data as of the
 * page's date, then its saved changes. Refused when the page started from
 * different data, or when the same export was already imported (unless `force`).
 */
export function importChanges(db: Db, file: unknown, o: { start: StartingData; force?: boolean; now?: string }): ImportResult {
  const f = check(file);
  if (!o.start.ids.includes(f.base)) {
    throw new HttpError(
      409,
      o.start.kind === 'demo'
        ? 'This server has demo data; set up the prospect list first (DATASET_PASSWORD), then import again'
        : 'This export comes from a page with different starting data',
      undefined,
      'other_base',
    );
  }
  const tag = `${f.epoch}:${f.changes.length ? f.changes[f.changes.length - 1].ts : 0}`;
  const done = (db.prepare(`SELECT value FROM meta WHERE key = 'changes_import'`).get() as { value: string } | undefined)?.value;
  if (done === tag && !o.force) throw new HttpError(409, 'These changes were already imported', undefined, 'already_imported');

  o.start.load(db, f.anchor);
  const now = o.now ?? new Date().toISOString();
  const refs = new Map<string, string>();
  for (const [ref, img] of Object.entries(f.images ?? {})) {
    if (!/^idb:[A-Za-z0-9-]{8,64}$/.test(ref) || typeof img?.data !== 'string') continue;
    const bytes = new Uint8Array(Buffer.from(img.data, 'base64'));
    const mime = bytes.length <= MAX_IMAGE_BYTES ? sniffImage(bytes) : null;
    if (mime) refs.set(ref, `img:${putImage(db, bytes, mime, now)}`);
  }
  let day = f.anchor;
  const { handle } = createRouter({ db, today: () => day });
  let applied = 0;
  const errors: string[] = [];
  for (const c of f.changes) {
    day = c.today;
    const { path, query } = split(c.path);
    const res = handle(c.method, path, query, remap(c.body, refs));
    if (res.status < 400) applied++;
    else errors.push(`${c.method} ${c.path}: ${(res.body as { error?: string } | undefined)?.error ?? res.status}`);
  }
  db.prepare(`INSERT INTO meta (key, value) VALUES ('changes_import', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(tag);
  return { applied, failed: errors.length, images: refs.size, errors: errors.slice(0, 20) };
}
