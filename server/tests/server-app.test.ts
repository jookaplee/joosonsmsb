// The server as deployed at joosons.com/joosonssalesmarketing: everything under
// the base path, the sign-in page and session cookie, photo upload, and card
// reading on the server (fake reader). No network beyond localhost.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { openDb } from '../db.ts';
import { seed } from '../seed.ts';
import { createApp, normalizeBase, type CardReader } from '../app.ts';
import { normalizeCardFields } from '../../shared/cards.ts';
import type { CardRow } from '../../shared/types.ts';

const TODAY = '2026-12-20';
const BASE = '/joosonssalesmarketing/';
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 0xff, 0xd9]);
let server: Server;
let origin = '';
let failNext = false;
const reads: number[] = [];

const reader: CardReader = {
  async read({ images, categories }) {
    reads.push(images.length);
    if (failNext) {
      failNext = false;
      throw new Error('Claude did not return the card details');
    }
    assert.ok(categories.length > 0);
    return {
      fields: normalizeCardFields({ name: 'Encik Hafiz', company: 'Kedai Hafiz', phones: [{ number: '0133334444', kind: 'mobile' }] }),
      is_card: true,
      confidence: 'high',
      category: null,
      model: 'claude-opus-5-6',
    };
  },
};

before(async () => {
  const db = openDb(':memory:');
  seed(db, { today: TODAY });
  const staticDir = mkdtempSync(join(tmpdir(), 'joosons-static-'));
  mkdirSync(join(staticDir, 'assets'));
  writeFileSync(join(staticDir, 'index.html'), '<!doctype html><html><head><base href="/"><title>App</title></head><body></body></html>');
  writeFileSync(join(staticDir, 'assets', 'app-123.js'), 'console.log(1)');
  writeFileSync(join(staticDir, 'manifest.webmanifest'), '{"name":"JOOSONS"}');
  const app = createApp({
    db,
    today: () => TODAY,
    basePath: 'joosonssalesmarketing',
    auth: { user: 'admin', password: 'rahsia-kuat' },
    cardReader: reader,
    cardFlags: { server: true },
    staticDir,
  });
  server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(() => server.close());

const req = (path: string, init: RequestInit & { cookie?: string } = {}) =>
  fetch(`${origin}${path}`, { redirect: 'manual', ...init, headers: { ...(init.headers as Record<string, string>), ...(init.cookie ? { cookie: init.cookie } : {}) } });

async function login(password = 'rahsia-kuat', ip?: string): Promise<Response> {
  return req(`${BASE}login`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', ...(ip ? { 'x-forwarded-for': ip } : {}) },
    body: new URLSearchParams({ user: 'admin', password, next: `${BASE}leads` }).toString(),
  });
}

describe('deployed under /joosonssalesmarketing with sign-in', () => {
  it('normalises the base path', () => {
    assert.deepEqual(['', '/', 'x', '/x', '/x/', '//x//'].map(normalizeBase), ['/', '/', '/x/', '/x/', '/x/', '/x/']);
  });

  it('redirects to the sign-in page and keeps the API closed', async () => {
    const bare = await req('/joosonssalesmarketing');
    assert.equal(bare.status, 301);
    assert.equal(bare.headers.get('location'), BASE);
    const page = await req(`${BASE}leads`, { headers: { accept: 'text/html' } });
    assert.equal(page.status, 302);
    assert.equal(page.headers.get('location'), `${BASE}login?next=${encodeURIComponent(`${BASE}leads`)}`);
    const api = await req(`${BASE}api/leads`);
    assert.equal(api.status, 401);
    assert.equal(((await api.json()) as { code: string }).code, 'auth_required');
    assert.equal((await req('/api/leads')).status, 404, 'nothing outside the base path');
    const form = await req(`${BASE}login`);
    assert.equal(form.status, 200);
    assert.match(await form.text(), /<form method="post" action="\/joosonssalesmarketing\/login">/);
    // The app shell's static files load without a session (the PWA manifest is fetched without cookies).
    assert.equal((await req(`${BASE}manifest.webmanifest`)).status, 200);
    assert.equal((await req(`${BASE}assets/app-123.js`)).status, 200);
    assert.equal((await req(`${BASE}api/health`)).status, 200);
  });

  it('signs in with the password, keeps a session cookie, and signs out', async () => {
    const wrong = await login('salah');
    assert.equal(wrong.status, 401);
    assert.match(await wrong.text(), /Kata laluan|kata laluan salah/i);
    const ok = await login();
    assert.equal(ok.status, 303);
    assert.equal(ok.headers.get('location'), `${BASE}leads`);
    const cookie = ok.headers.get('set-cookie') ?? '';
    assert.match(cookie, /^joosons_session=[^;]+; Path=\/joosonssalesmarketing\/; Max-Age=5184000; HttpOnly; SameSite=Lax$/);
    const session = cookie.split(';')[0];
    const leads = await req(`${BASE}api/leads?pageSize=1`, { cookie: session });
    assert.equal(leads.status, 200);
    const me = (await (await req(`${BASE}api/session`, { cookie: session })).json()) as { auth: boolean; user: string };
    assert.deepEqual(me, { auth: true, user: 'admin' });
    const shell = await req(`${BASE}accounts/3`, { cookie: session, headers: { accept: 'text/html' } });
    assert.equal(shell.status, 200);
    assert.match(await shell.text(), /<base href="\/joosonssalesmarketing\/">/);
    assert.equal((await req(`${BASE}index.html`, { cookie: session })).headers.get('location'), BASE);
    const forged = await req(`${BASE}api/leads`, { cookie: session.replace(/.$/, (c) => (c === 'A' ? 'B' : 'A')) });
    assert.equal(forged.status, 401);
    // Scripts may still use HTTP Basic.
    const basic = await req(`${BASE}api/leads?pageSize=1`, { headers: { authorization: `Basic ${Buffer.from('admin:rahsia-kuat').toString('base64')}` } });
    assert.equal(basic.status, 200);
    const out = await req(`${BASE}logout`, { method: 'POST', cookie: session });
    assert.equal(out.status, 303);
    assert.match(out.headers.get('set-cookie') ?? '', /Max-Age=0/);
  });

  it('slows down password guessing', async () => {
    let last = 0;
    for (let i = 0; i < 11; i++) last = (await login('salah', '10.9.9.9')).status;
    assert.equal(last, 429);
    assert.equal((await login('rahsia-kuat', '10.9.9.9')).status, 429, 'even the right password waits');
    assert.equal((await login('rahsia-kuat', '10.9.9.8')).status, 303, 'other addresses are not affected');
  });

  it('stores card photos and reads the card on the server', async () => {
    const session = ((await login()).headers.get('set-cookie') ?? '').split(';')[0];
    const up = await req(`${BASE}api/images`, { method: 'POST', cookie: session, headers: { 'content-type': 'image/jpeg' }, body: JPEG });
    assert.equal(up.status, 201);
    const { ref, id } = (await up.json()) as { ref: string; id: number };
    assert.equal(ref, `img:${id}`);
    const img = await req(`${BASE}api/images/${id}`, { cookie: session });
    assert.equal(img.headers.get('content-type'), 'image/jpeg');
    assert.equal(img.headers.get('x-content-type-options'), 'nosniff');
    assert.deepEqual([...new Uint8Array(await img.arrayBuffer())], [...JPEG]);
    assert.equal((await req(`${BASE}api/images/${id}`)).status, 401, 'photos need a session');
    const svg = await req(`${BASE}api/images`, { method: 'POST', cookie: session, headers: { 'content-type': 'image/svg+xml' }, body: '<svg/>' });
    assert.equal(svg.status, 415);
    const big = await req(`${BASE}api/images`, { method: 'POST', cookie: session, headers: { 'content-type': 'image/jpeg' }, body: new Uint8Array(9 * 1024 * 1024) });
    assert.equal(big.status, 413);

    const json = { 'content-type': 'application/json' };
    const card = (await (await req(`${BASE}api/cards`, { method: 'POST', cookie: session, headers: json, body: JSON.stringify({ front: ref, source: 'Lawatan' }) })).json()) as CardRow;
    assert.equal(card.created_by, 'admin');
    const read = await req(`${BASE}api/cards/${card.id}/read`, { method: 'POST', cookie: session });
    assert.equal(read.status, 200);
    const done = (await read.json()) as CardRow;
    assert.deepEqual([done.status, done.fields?.name, done.fields?.phones[0].number, done.model], ['read', 'Encik Hafiz', '013-3334444', 'claude-opus-5-6']);
    assert.deepEqual(reads, [1]);

    failNext = true;
    const card2 = (await (await req(`${BASE}api/cards`, { method: 'POST', cookie: session, headers: json, body: JSON.stringify({ front: ref }) })).json()) as CardRow;
    const bad = await req(`${BASE}api/cards/${card2.id}/read`, { method: 'POST', cookie: session });
    assert.equal(bad.status, 502);
    const after = (await (await req(`${BASE}api/cards/${card2.id}`, { cookie: session })).json()) as { card: CardRow };
    assert.deepEqual([after.card.status, after.card.error], ['failed', 'Claude did not return the card details']);
    const summary = (await (await req(`${BASE}api/cards/summary`, { cookie: session })).json()) as { server: boolean };
    assert.equal(summary.server, true);
  });
});
