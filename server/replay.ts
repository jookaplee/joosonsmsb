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
import { changesFileProblem, changesFileTag, DEVICE_PHOTO_REF, type ChangesFile } from '../shared/changes-file.ts';

export type { ChangesFile, ExportedChange } from '../shared/changes-file.ts';

export interface ImportResult {
  applied: number;
  failed: number;
  images: number;
  errors: string[];
}

function check(file: unknown): ChangesFile {
  const problem = changesFileProblem(file);
  if (problem) throw new HttpError(400, `Not an export of saved changes: ${problem}`, undefined, 'bad_export');
  return file as ChangesFile;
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
  const tag = changesFileTag(f);
  const done = (db.prepare(`SELECT value FROM meta WHERE key = 'changes_import'`).get() as { value: string } | undefined)?.value;
  if (done === tag && !o.force) throw new HttpError(409, 'These changes were already imported', undefined, 'already_imported');

  o.start.load(db, f.anchor);
  const now = o.now ?? new Date().toISOString();
  const refs = new Map<string, string>();
  for (const [ref, img] of Object.entries(f.images ?? {})) {
    if (!DEVICE_PHOTO_REF.test(ref) || typeof img?.data !== 'string') continue;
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
