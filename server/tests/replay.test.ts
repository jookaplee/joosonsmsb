// Moving a browser-only page's saved work onto the server: the starting data
// (plain or password-protected prospect list), the export of saved changes from
// the in-browser API (sql.js), and replaying it on node:sqlite.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SqlJsStatic } from 'sql.js';
import { openDb } from '../db.ts';
import { createRouter } from '../routes.ts';
import { loadStartingData, DEMO_BASE_ID } from '../dataset.ts';
import { importChanges, type ChangesFile } from '../replay.ts';
import { createLocalApi, crmBase, DEMO_BASE } from '../../client/src/standalone/local-api.ts';
import type { ChangeRecord, Meta, Store } from '../../client/src/standalone/persistence.ts';
import { memoryStore as journalStore } from '../../client/src/standalone/persistence.ts';
import { sealDataset } from '../../shared/dataset-crypto.ts';
import type { CardRow, LeadRow, Paged } from '../../shared/types.ts';

const require = createRequire(import.meta.url);
const initSqlJs = require('sql.js/dist/sql-asm-memory-growth.js') as () => Promise<SqlJsStatic>;
const ANCHOR = '2026-11-18';

const dataset = {
  leads: [
    { category: 'restoran_halal_western', name: 'Grill Satu', owner: 'Encik Satu', phone: '012-1111111', primaryRegion: 'Selangor' },
    { category: 'kafe_premium_steak_bbq', name: 'Kafe Dua', owner: 'Puan Dua', phone: '012-2222222', primaryRegion: 'Johor' },
  ],
};

function memoryStore(): Store & { changes: ChangeRecord[] } {
  let meta: Meta | null = null;
  const changes: ChangeRecord[] = [];
  return {
    kind: 'device',
    canWrite: true,
    changes,
    readMeta: async () => meta,
    writeMeta: async (m) => {
      meta = m;
    },
    listChanges: async (epoch, afterTs = 0) => changes.filter((c) => c.epoch === epoch && c.ts > afterTs),
    appendChange: async (c) => {
      changes.push(c);
    },
    pruneOtherEpochs: async () => {},
  };
}

/** A browser-only page with the prospect list, some work done in it, and its export file. */
async function pageWithWork(text: string) {
  const SQL = await initSqlJs();
  let day = ANCHOR;
  const page = await createLocalApi({ SQL, store: memoryStore(), base: crmBase(text), today: () => day });
  const call = async <T,>(method: string, path: string, body?: unknown) => {
    const res = await page.request(method, path, body);
    assert.ok(res.status < 400, `${method} ${path} -> ${res.status}`);
    return res.body as T;
  };
  await call('PATCH', '/leads/1', { status: 'mql' });
  day = '2026-11-25';
  const lead = await call<LeadRow>('POST', '/leads', { name: 'Puan Baharu', company: 'Syarikat Baharu', segment: 'smb', region: 'northern', channel: 'events', industry: 'other' });
  const card = await call<CardRow>('POST', '/cards', { front: 'idb:0123456789abcdef', source: 'Pameran' });
  await call('PATCH', `/cards/${card.id}`, { fields: { name: 'Encik Kad', company: 'Kad Sdn Bhd', phones: [{ number: '0135556666', kind: 'mobile' }] } });
  await call('POST', `/cards/${card.id}/save`, { industry: 'other' });
  const exp = await page.exportChanges();
  const file: ChangesFile = {
    app: 'joosonsmsb',
    kind: 'changes',
    version: 1,
    exported_at: '2026-12-01T00:00:00.000Z',
    ...exp,
    images: { 'idb:0123456789abcdef': { mime: 'image/jpeg', data: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]).toString('base64') } },
  };
  return { page, file, lead, call };
}

describe('starting data on a server', () => {
  it('opens the password-protected prospect list with DATASET_PASSWORD', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'joosons-data-'));
    const sealedPath = join(dir, 'sealed.json');
    writeFileSync(sealedPath, JSON.stringify(await sealDataset(JSON.stringify(dataset), 'kata-laluan-ujian', 1000)));
    const none = join(dir, 'none.json');
    const start = await loadStartingData({ datasetPath: none, sealedPath, password: 'Kata Laluan Ujian', log: () => {} });
    assert.equal(start.kind, 'crm');
    // Same name as the page that embeds this list, so its saved changes can move here.
    assert.ok(start.ids.includes(crmBase(JSON.stringify(dataset)).id));
    const db = openDb(':memory:');
    start.load(db, ANCHOR);
    assert.equal((db.prepare('SELECT COUNT(*) AS n FROM leads').get() as { n: number }).n, 2);
    await assert.rejects(() => loadStartingData({ datasetPath: none, sealedPath, password: 'salah', log: () => {} }), /does not open/);
    const demo = await loadStartingData({ datasetPath: none, sealedPath, log: () => {} });
    assert.deepEqual([demo.kind, demo.ids], ['demo', [DEMO_BASE_ID]]);
    assert.equal(DEMO_BASE_ID, DEMO_BASE.id);
  });
});

describe('moving saved changes to the server', () => {
  it('reproduces the page on the server, with its card photos', async () => {
    const text = JSON.stringify(dataset);
    const { file, call } = await pageWithWork(text);
    const dir = mkdtempSync(join(tmpdir(), 'joosons-data-'));
    const datasetPath = join(dir, 'crm-dataset.json');
    writeFileSync(datasetPath, text);
    const start = await loadStartingData({ datasetPath, sealedPath: join(dir, 'none'), log: () => {} });
    const db = openDb(':memory:');
    start.load(db, '2026-12-20');
    const result = importChanges(db, JSON.parse(JSON.stringify(file)), { start });
    assert.deepEqual([result.applied, result.failed, result.images], [file.changes.length, 0, 1]);

    const { handle } = createRouter({ db, today: () => '2026-12-20' });
    const server = handle('GET', '/leads', { pageSize: '50', sort: 'name', dir: 'asc' }, undefined).body as Paged<LeadRow>;
    const page = await call<Paged<LeadRow>>('GET', '/leads?pageSize=50&sort=name&dir=asc');
    const view = (rows: LeadRow[]) => rows.map((l) => [l.id, l.name, l.status, l.phone, l.created_at, l.business_id]);
    assert.deepEqual(view(server.rows), view(page.rows), 'same leads, ids and dates as in the page');
    const cards = handle('GET', '/cards', {}, undefined).body as Paged<CardRow>;
    assert.match(cards.rows[0].front ?? '', /^img:\d+$/, 'the photo now lives on the server');
    assert.equal(cards.rows[0].status, 'saved');

    assert.equal(throwsCode(() => importChanges(db, file, { start })), 'already_imported');
    assert.equal(importChanges(db, file, { start, force: true }).failed, 0);
    const other = { ...file, base: 'crm-other' };
    assert.equal(throwsCode(() => importChanges(db, other, { start })), 'other_base');
    assert.equal(throwsCode(() => importChanges(db, { app: 'x' }, { start })), 'bad_export');
  });
});

describe('moving saved changes to another browser-only page', () => {
  const view = (rows: LeadRow[]) => rows.map((l) => [l.id, l.name, l.status, l.phone, l.created_at, l.business_id]);
  const code = (r: { body: unknown }) => (r.body as { code?: string }).code;
  const LIST = '/leads?pageSize=50&sort=name&dir=asc';

  it('reproduces the old page here (old Safari link -> joosons.com), kept across reloads', async () => {
    const text = JSON.stringify(dataset);
    const { file, call } = await pageWithWork(text);
    const SQL = await initSqlJs();
    const store = journalStore();
    const kept: string[] = [];
    const savePhotos = async (images: Record<string, { mime: string; data: string }>) => {
      kept.push(...Object.keys(images));
      return Object.keys(images).length;
    };
    const open = () => createLocalApi({ SQL, store, base: crmBase(text), today: () => '2026-12-20', savePhotos });
    const here = await open();
    // Work done here before the move is replaced by the old page's.
    assert.equal((await here.request('PATCH', '/leads/2', { status: 'sql' })).status, 200);

    const res = await here.request('POST', '/admin/import-changes', JSON.parse(JSON.stringify(file)));
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { applied: file.changes.length, failed: 0, images: 1, errors: [] });
    assert.deepEqual(kept, ['idb:0123456789abcdef']);
    const old = await call<Paged<LeadRow>>('GET', LIST);
    assert.deepEqual(view(((await here.request('GET', LIST)).body as Paged<LeadRow>).rows), view(old.rows), 'same leads, ids and dates as on the old page');
    const cards = (await here.request('GET', '/cards')).body as Paged<CardRow>;
    assert.equal(cards.rows[0].front, 'idb:0123456789abcdef', 'the photo keeps its reference in this device');

    // Reload: this browser now keeps the imported journal, on the old page's dates.
    const again = await open();
    assert.deepEqual(view(((await again.request('GET', LIST)).body as Paged<LeadRow>).rows), view(old.rows));
    assert.equal(store.meta?.anchor, file.anchor);
    assert.ok(store.changes.every((c) => c.epoch === store.meta?.epoch), 'the earlier changes were removed');
    // New work goes on top of the imported changes.
    assert.equal((await again.request('PATCH', '/leads/2', { status: 'sql' })).status, 200);
    assert.equal(store.changes.length, file.changes.length + 1);

    assert.equal(code(await again.request('POST', '/admin/import-changes', file)), 'already_imported');
    assert.equal((await again.request('POST', '/admin/import-changes?force=1', file)).status, 200);
    assert.equal(code(await again.request('POST', '/admin/import-changes', { ...file, base: 'crm-other' })), 'other_base');
    assert.equal(code(await again.request('POST', '/admin/import-changes', { app: 'x' })), 'bad_export');
  });

  it('leaves the page as it was when the import cannot be saved', async () => {
    const text = JSON.stringify(dataset);
    const { file } = await pageWithWork(text);
    const SQL = await initSqlJs();
    const store = journalStore();
    const here = await createLocalApi({ SQL, store, base: crmBase(text), today: () => '2026-12-20' });
    assert.equal((await here.request('PATCH', '/leads/2', { status: 'sql' })).status, 200);
    store.failNextWrite = true;
    const res = await here.request('POST', '/admin/import-changes', file);
    assert.deepEqual([res.status, code(res)], [503, 'persist_failed']);
    assert.equal(((await here.request('GET', '/leads/2')).body as LeadRow).status, 'sql');
    const reloaded = await createLocalApi({ SQL, store, base: crmBase(text), today: () => '2026-12-21' });
    assert.equal(((await reloaded.request('GET', '/leads/2')).body as LeadRow).status, 'sql');
    assert.equal(store.changes.length, 1);
    // A page that cannot save in this browser (private mode) cannot import either.
    const memory = await createLocalApi({ SQL, store: null, base: crmBase(text) });
    assert.deepEqual(await memory.request('POST', '/admin/import-changes', file).then((r) => [r.status, code(r)]), [403, 'read_only']);
  });
});

function throwsCode(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (e) {
    return (e as { code?: string }).code;
  }
  return undefined;
}
