// The file "Export saved changes" downloads from a browser-only page, and its
// checks. Shared by the server import (server/replay.ts) and the browser-only
// import (client/src/standalone/local-api.ts), e.g. moving work from the old
// Safari link to joosons.com/joosonssalesmarketing.

export interface ExportedChange {
  ts: number;
  method: string;
  path: string;
  today: string;
  body: unknown;
}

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

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const METHODS = new Set(['POST', 'PATCH', 'PUT', 'DELETE']);

/** A photo reference made by a browser-only page ("idb:<id>"). */
export const DEVICE_PHOTO_REF = /^idb:[A-Za-z0-9-]{8,64}$/;

/** Why `file` is not a usable export of saved changes, or null when it is. */
export function changesFileProblem(file: unknown): string | null {
  const f = file as Partial<ChangesFile> | null;
  if (!f || typeof f !== 'object' || f.app !== 'joosonsmsb' || f.kind !== 'changes' || f.version !== 1) return 'unknown file';
  if (typeof f.base !== 'string' || typeof f.epoch !== 'string' || !DATE.test(String(f.anchor))) return 'missing base or date';
  if (!Array.isArray(f.changes) || f.changes.length > 100_000) return 'no list of changes';
  for (const c of f.changes) {
    if (!c || typeof c !== 'object' || !METHODS.has(String(c.method)) || typeof c.path !== 'string' || !c.path.startsWith('/') || !DATE.test(String(c.today))) {
      return 'a change is malformed';
    }
  }
  return null;
}

/** Identifies one export, so importing the same file twice can be noticed. */
export function changesFileTag(f: ChangesFile): string {
  return `${f.epoch}:${f.changes.length ? f.changes[f.changes.length - 1].ts : 0}`;
}
