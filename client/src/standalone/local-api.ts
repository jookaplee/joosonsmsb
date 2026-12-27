// In-browser API for the standalone build: the same router the Node server
// uses, backed by SQLite compiled to plain JavaScript (sql.js, asm.js build -
// no WebAssembly, so it runs under strict content-security policies too).
//
// Persistence: when the page is opened in a claude.ai viewer that grants the
// artifact `db` capability, every successful change is appended to a journal
// there (see persistence.ts) and replayed on the next load. Anywhere else the
// data lives in memory for the session.
import type { SqlJsStatic } from 'sql.js';
import { initSchema, type Db } from '../../../server/schema.ts';
import { seed } from '../../../server/seed.ts';
import { createRouter, type ApiResult } from '../../../server/routes.ts';
import { todayLocal } from '../../../shared/dates.ts';
import { wrapSqlJs } from './sqljs-db.ts';
import { browserStore, connectArtifactStore, type ChangeRecord, type Store } from './persistence.ts';
import { datasetFingerprint, importCrm, parseCrmInput } from '../../../server/import-crm.ts';
import { sealedDataset, unlockedDataset } from './unlock.ts';
import { changesFileProblem, changesFileTag, type ChangesFile } from '../../../shared/changes-file.ts';

export type PersistenceMode = 'cloud' | 'device' | 'memory' | 'readonly';

export interface PersistenceInfo {
  mode: PersistenceMode;
  /** Changes replayed from storage on this load (plus any saved since). */
  savedChanges: number;
  /** Date the demo data was generated from. */
  anchor: string;
}

const MUTATING = new Set(['POST', 'PATCH', 'PUT', 'DELETE']);
const randomId = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);

/** The data a fresh database starts from. `id` changes whenever the data would. */
export interface BaseData {
  id: string;
  load: (db: Db, today: string) => void;
}

/** Bump the version when the demo generator changes in a way that alters ids. */
export const DEMO_BASE: BaseData = { id: 'demo-2', load: (db, today) => void seed(db, { today }) };

/** Starting data from an imported prospect list (the CRM export JSON or HTML). */
export function crmBase(text: string): BaseData {
  const dataset = parseCrmInput(text);
  return { id: `crm-${datasetFingerprint(text)}`, load: (db, today) => void importCrm(db, dataset, { today }) };
}

/** Keeps the card photos of an imported export in this device; returns how many were kept. */
export type SavePhotos = (images: Record<string, { mime: string; data: string }>) => Promise<number>;

/** Creates an API instance. `store` null = in-memory only. */
export async function createLocalApi(deps: { SQL: SqlJsStatic; store: Store | null; today?: () => string; base?: BaseData; savePhotos?: SavePhotos }) {
  const today = deps.today ?? todayLocal;
  const { SQL, store } = deps;
  const base = deps.base ?? DEMO_BASE;
  const origin = randomId();

  let mode: PersistenceMode = store ? (store.canWrite ? store.kind : 'readonly') : 'memory';
  const saving = () => mode === 'cloud' || mode === 'device';
  let db: Db;
  let handle: (m: string, p: string, q: Record<string, string>, b: unknown) => ApiResult;
  let anchor = today();
  let epoch = 'e1';
  let journal: ChangeRecord[] = [];
  /** Whether the stored meta document matches this session's epoch and anchor. */
  let metaSaved = false;
  /** Saved changes exist for different starting data and should be cleaned up. */
  let staleData = false;
  /** Business date seen by the router; overridden while replaying old changes. */
  let replayDate: string | null = null;

  const split = (pathAndQuery: string) => {
    const url = new URL(pathAndQuery, 'http://local');
    const query: Record<string, string> = {};
    url.searchParams.forEach((v, k) => {
      query[k] = v;
    });
    return { path: url.pathname, query };
  };

  const apply = (c: ChangeRecord): ApiResult => {
    const { path, query } = split(c.path);
    replayDate = c.today;
    try {
      return handle(c.method, path, query, c.body === undefined ? undefined : JSON.parse(JSON.stringify(c.body)));
    } finally {
      replayDate = null;
    }
  };

  /** Rebuilds the starting data from `seedDate` and replays `changes` on top. Returns the changes that failed. */
  const build = (seedDate: string, changes: ChangeRecord[]): string[] => {
    const raw = new SQL.Database();
    db = wrapSqlJs(raw);
    initSchema(db);
    base.load(db, seedDate);
    handle = createRouter({ db, today: () => replayDate ?? today(), appName: 'JOOSONS', allowReset: true }).handle;
    anchor = seedDate;
    const errors: string[] = [];
    for (const c of changes) {
      const res = apply(c);
      if (res.status >= 400) errors.push(`${c.method} ${c.path}: ${(res.body as { error?: string } | undefined)?.error ?? res.status}`);
    }
    if (errors.length) console.warn(`[joosonsmsb] ${errors.length} saved change(s) could not be replayed`);
    journal = [...changes];
    return errors;
  };

  // Initial load.
  let changes: ChangeRecord[] = [];
  if (store) {
    try {
      const meta = await store.readMeta();
      if (meta && meta.base === base.id) {
        epoch = meta.epoch;
        changes = await store.listChanges(epoch);
        if (changes.length) {
          anchor = meta.anchor;
          metaSaved = true;
        }
      } else if (meta) {
        // The starting data changed: earlier changes belong to other data. Start afresh;
        // they are removed once this session saves its first change.
        epoch = randomId();
        staleData = true;
      }
    } catch (err) {
      console.warn('[joosonsmsb] could not read saved changes; continuing without saving', err);
      mode = 'memory';
      changes = [];
    }
  }
  // With no saved changes the demo data always starts from today.
  build(changes.length ? anchor : today(), changes);

  const lastTs = () => (journal.length ? journal[journal.length - 1].ts : 0);
  const err = (status: number, code: string, message: string): ApiResult => ({ status, body: { error: message, code } });

  /** Saves one change; on failure rebuilds from the saved journal so memory matches storage. */
  const persist = async (method: string, pathAndQuery: string, body: unknown): Promise<ApiResult | null> => {
    if (!store || !saving()) return null;
    const change: ChangeRecord = {
      epoch,
      ts: Math.max(Date.now(), lastTs() + 1),
      method,
      path: pathAndQuery,
      today: today(),
      body: body === undefined ? undefined : JSON.parse(JSON.stringify(body)),
      origin,
    };
    try {
      if (!metaSaved) {
        await store.writeMeta({ epoch, anchor, base: base.id });
        metaSaved = true;
        if (staleData) {
          staleData = false;
          void store.pruneOtherEpochs(epoch).catch(() => {});
        }
      }
      await store.appendChange(change);
      journal.push(change);
      return null;
    } catch (e) {
      const code = (e as { code?: string }).code;
      if (code === 'invalid_argument' || code === 'not_granted' || code === 'revoked') mode = 'readonly';
      build(anchor, journal);
      return mode === 'readonly'
        ? err(403, 'read_only', 'You can view this page but not save changes.')
        : err(503, 'persist_failed', 'The change could not be saved. Please try again.');
    }
  };

  /** Applies changes other people saved since this page loaded, before writing on top of them. */
  const syncForeign = async () => {
    if (!store || !saving()) return;
    try {
      const newer = await store.listChanges(epoch, lastTs());
      for (const c of newer) {
        apply(c);
        journal.push(c);
      }
    } catch {
      /* best effort: the write below still orders after everything we know */
    }
  };

  const reset = async (): Promise<ApiResult> => {
    if (mode === 'readonly') return err(403, 'read_only', 'You can view this page but not save changes.');
    const date = today();
    if (store && saving()) {
      const next = randomId();
      try {
        await store.writeMeta({ epoch: next, anchor: date, base: base.id });
      } catch {
        return err(503, 'persist_failed', 'The change could not be saved. Please try again.');
      }
      epoch = next;
      metaSaved = true;
      void store.pruneOtherEpochs(next).catch(() => {});
    }
    build(date, []);
    const counts = db.prepare(
      `SELECT (SELECT COUNT(*) FROM reps) AS reps, (SELECT COUNT(*) FROM accounts) AS accounts, (SELECT COUNT(*) FROM campaigns) AS campaigns,
              (SELECT COUNT(*) FROM leads) AS leads, (SELECT COUNT(*) FROM deals) AS deals, (SELECT COUNT(*) FROM activities) AS activities`,
    ).get();
    return { status: 200, body: counts };
  };

  /**
   * Replaces this page's data with an export from another browser-only page
   * (e.g. the old Safari link): its starting data as of that page's date, then
   * its saved changes, as the server import does (server/replay.ts). The new
   * journal is saved before the switch, so a failed save leaves the page as it was.
   */
  const importFile = async (file: unknown, force: boolean): Promise<ApiResult> => {
    if (!store || !saving()) return err(403, 'read_only', 'You can view this page but not save changes.');
    const problem = changesFileProblem(file);
    if (problem) return err(400, 'bad_export', `Not an export of saved changes: ${problem}`);
    const f = file as ChangesFile;
    if (f.base !== base.id) return err(409, 'other_base', 'This export comes from a page with different starting data');
    const tag = changesFileTag(f);
    if (!force) {
      const meta = await store.readMeta().catch(() => null);
      if (meta?.base === base.id && meta.imported === tag) return err(409, 'already_imported', 'These changes were already imported');
    }
    const next = randomId();
    let prev = 0;
    const records: ChangeRecord[] = f.changes.map((c) => {
      const ts = typeof c.ts === 'number' && Number.isFinite(c.ts) && c.ts > prev ? c.ts : prev + 1;
      prev = ts;
      return { epoch: next, ts, method: c.method, path: c.path, today: c.today, body: c.body === undefined ? undefined : JSON.parse(JSON.stringify(c.body)), origin };
    });
    // Photos first: when the data appears, its card photos are already there.
    const images = deps.savePhotos ? await deps.savePhotos(f.images ?? {}).catch(() => 0) : 0;
    try {
      if (store.appendChanges) await store.appendChanges(records);
      else for (const r of records) await store.appendChange(r);
      await store.writeMeta({ epoch: next, anchor: f.anchor, base: base.id, imported: tag });
    } catch {
      void store.pruneOtherEpochs(epoch).catch(() => {}); // drops what was saved of the import
      return err(503, 'persist_failed', 'The change could not be saved. Please try again.');
    }
    epoch = next;
    metaSaved = true;
    staleData = false;
    void store.pruneOtherEpochs(next).catch(() => {});
    const errors = build(f.anchor, records);
    return { status: 200, body: { applied: records.length - errors.length, failed: errors.length, images, errors: errors.slice(0, 20) } };
  };

  // Writes run one at a time, in order.
  let queue: Promise<unknown> = Promise.resolve();
  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const next = queue.then(fn, fn);
    queue = next.catch(() => {});
    return next;
  };

  async function request(method: string, pathAndQuery: string, body?: unknown): Promise<{ status: number; body: unknown }> {
    const m = method.toUpperCase();
    const { path, query } = split(pathAndQuery);
    let res: ApiResult;
    if (m === 'GET' && path === '/_persistence') {
      const info: PersistenceInfo = { mode, savedChanges: journal.length, anchor };
      res = { status: 200, body: info };
    } else if (!MUTATING.has(m)) {
      res = handle(m, path, query, undefined);
    } else {
      res = await serial(async () => {
        if (path === '/admin/reset') return reset();
        if (path === '/admin/import-changes' && m === 'POST') return importFile(body, query.force === '1');
        if (mode === 'readonly') return err(403, 'read_only', 'You can view this page but not save changes.');
        await syncForeign();
        const input = body === undefined ? undefined : JSON.parse(JSON.stringify(body));
        const out = handle(m, path, query, input);
        if (out.status >= 400) return out;
        return (await persist(m, pathAndQuery, input)) ?? out;
      });
    }
    return { status: res.status, body: res.body === undefined ? undefined : JSON.parse(JSON.stringify(res.body)) };
  }

  /** Everything saved on top of the starting data, for moving it to a server (see server/replay.ts). */
  async function exportChanges(): Promise<{ base: string; anchor: string; epoch: string; changes: Pick<ChangeRecord, 'ts' | 'method' | 'path' | 'today' | 'body'>[] }> {
    await serial(async () => syncForeign());
    return { base: base.id, anchor, epoch, changes: journal.map(({ ts, method, path, today: day, body }) => ({ ts, method, path, today: day, body })) };
  }

  return { request, exportChanges };
}

// ---------- The page's single instance ----------

let instance: ReturnType<typeof createLocalApi> | null = null;
let devicePhotoSaver: SavePhotos | null = null;

/** How this page keeps the card photos of an imported export (cards/photos.ts, set by the import dialog). */
export function setDevicePhotoSaver(save: SavePhotos): void {
  devicePhotoSaver = save;
}

function api() {
  // A locked page must never fall back to demo data: the base mismatch would
  // start a fresh journal and drop the changes saved with the prospect list.
  if (!instance && sealedDataset() && !unlockedDataset()) return Promise.reject(new Error('dataset_locked'));
  instance ??= (async () => {
    const [{ default: initSqlJs }, cloud] = await Promise.all([import('sql.js/dist/sql-asm-memory-growth.js'), connectArtifactStore()]);
    // Outside a claude.ai viewer (or when its database is unavailable) keep changes in this browser.
    const store = cloud ?? browserStore();
    const SQL = await initSqlJs();
    // A prospect list embedded in the page replaces the demo data: either plain
    // (<script id="crm-dataset">) or password-protected and already unlocked.
    const doc = (globalThis as { document?: { getElementById(id: string): { textContent: string | null } | null } }).document;
    const embedded = unlockedDataset() ?? doc?.getElementById('crm-dataset')?.textContent;
    let base = DEMO_BASE;
    if (embedded && embedded.trim()) {
      try {
        base = crmBase(embedded);
      } catch (e) {
        console.warn('[joosonsmsb] embedded dataset could not be read; using demo data', e);
      }
    }
    return createLocalApi({ SQL, store, base, savePhotos: (images) => (devicePhotoSaver ? devicePhotoSaver(images) : Promise.resolve(0)) });
  })();
  return instance;
}

/** The saved changes of this page (for "Export saved changes"). */
export async function localExport() {
  return (await api()).exportChanges();
}

/** Same contract as an HTTP call: JSON in, JSON out, status code. */
export async function localRequest(method: string, pathAndQuery: string, body?: unknown): Promise<{ status: number; body: unknown }> {
  return (await api()).request(method, pathAndQuery, body);
}
