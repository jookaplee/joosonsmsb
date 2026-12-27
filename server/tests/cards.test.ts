// Business cards: storing photos, Claude's reading (with a fake client), review
// and saving as a lead and account, duplicates, and deleting. No network.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type Anthropic from '@anthropic-ai/sdk';
import { openDb } from '../db.ts';
import { seed } from '../seed.ts';
import { createRouter } from '../routes.ts';
import { deleteImageRefs, getImage, putImage, sniffImage } from '../images-store.ts';
import { readCard, CardReadError } from '../../shared/card-reader.ts';
import { cardSchema, normalizeCardFields, toVCard, type CardReading } from '../../shared/cards.ts';
import type { AccountDetail, CardDetail, CardRow, CardSaveResult, CardSummary, LeadRow, Paged } from '../../shared/types.ts';

const TODAY = '2026-12-20';
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 0xff, 0xd9]);

function setup() {
  const db = openDb(':memory:');
  seed(db, { today: TODAY });
  const { handle } = createRouter({ db, today: () => TODAY, cardFlags: { server: true } });
  const call = <T,>(method: string, path: string, body?: unknown, query: Record<string, unknown> = {}, user?: string) => {
    const res = handle(method, path, query, body, { user });
    return res as { status: number; body: T };
  };
  const ok = <T,>(method: string, path: string, body?: unknown, query: Record<string, unknown> = {}, user?: string) => {
    const res = call<T>(method, path, body, query, user);
    assert.ok(res.status < 400, `${method} ${path} -> ${res.status} ${JSON.stringify(res.body)}`);
    return res.body;
  };
  return { db, call, ok };
}

const reading = (over: Partial<CardReading['fields']> = {}): CardReading => ({
  fields: normalizeCardFields({
    name: 'Puan Aisyah Rahman',
    title: 'Pengurus Pembelian',
    company: 'Hotel Seri Pantai',
    legal_name: 'Seri Pantai Hospitality Sdn. Bhd. (201501012345)',
    phones: [
      { number: '+60 12-345 6789', kind: 'mobile' },
      { number: '04-261 1234', kind: 'office' },
      { number: '04-261 1235', kind: 'fax' },
    ],
    emails: ['Aisyah@SeriPantai.com.my'],
    website: 'www.seripantai.com.my',
    address: '1 Jalan Pantai, 10450 George Town, Pulau Pinang',
    city: 'George Town',
    state: 'Pulau Pinang',
    postcode: '10450',
    country: 'Malaysia',
    instagram: '@seripantai',
    ...over,
  }),
  is_card: true,
  confidence: 'high',
  category: 'restoran_halal_western',
  model: 'claude-opus-5-6',
});

describe('photos', () => {
  it('accepts only real images and deletes server photos by reference', () => {
    const { db } = setup();
    assert.equal(sniffImage(JPEG), 'image/jpeg');
    assert.equal(sniffImage(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), 'image/png');
    assert.equal(sniffImage(new TextEncoder().encode('RIFF\0\0\0\0WEBPVP8 ')), 'image/webp');
    assert.equal(sniffImage(new TextEncoder().encode('<svg onload=alert(1)>')), null);
    const id = putImage(db, JPEG, 'image/jpeg', TODAY);
    assert.deepEqual([...getImage(db, id)!.data], [...JPEG]);
    deleteImageRefs(db, [`img:${id}`, 'idb:0123456789abcdef', null]);
    assert.equal(getImage(db, id), null);
  });
});

describe('business cards', () => {
  it('turns a reviewed card into a lead and an account with every detail', () => {
    const { db, call, ok } = setup();
    const front = `img:${putImage(db, JPEG, 'image/jpeg', TODAY)}`;
    const card = ok<CardRow>('POST', '/cards', { front, source: 'MIHAS 2026' }, {}, 'admin');
    assert.deepEqual([card.status, card.created_by, card.source], ['new', 'admin', 'MIHAS 2026']);
    assert.equal(call('POST', '/cards', { front: 'javascript:alert(1)' }).status, 400, 'photo references are checked');

    const read = ok<CardRow>('PATCH', `/cards/${card.id}`, { reading: reading() });
    assert.equal(read.status, 'read');
    assert.equal(read.category, 'restoran_halal_western');
    assert.deepEqual(read.fields!.phones, [
      { number: '012-3456789', kind: 'mobile' },
      { number: '04-2611234', kind: 'office' },
      { number: '04-2611235', kind: 'fax' },
    ]);
    assert.deepEqual(read.fields!.emails, ['aisyah@seripantai.com.my']);
    assert.equal(read.fields!.website, 'https://www.seripantai.com.my/');
    assert.equal(ok<CardSummary>('GET', '/cards/summary').counts.read, 1);

    const saved = ok<CardSaveResult>('POST', `/cards/${card.id}/save`, { fields: read.fields, industry: 'restoran_halal_western', segment: 'midmarket' });
    assert.equal(saved.created, true);
    assert.equal(saved.card.status, 'saved');
    const lead = ok<LeadRow>('GET', `/leads/${saved.lead_id}`);
    assert.deepEqual(
      [lead.name, lead.title, lead.company, lead.phone, lead.email, lead.channel, lead.region, lead.segment, lead.status, lead.account_id],
      ['Puan Aisyah Rahman', 'Pengurus Pembelian', 'Hotel Seri Pantai', '012-3456789', 'aisyah@seripantai.com.my', 'events', 'northern', 'midmarket', 'new', saved.account_id],
    );
    assert.ok(lead.business_id, 'the lead belongs to a business');
    const acct = ok<AccountDetail>('GET', `/accounts/${saved.account_id}`);
    assert.deepEqual(
      [acct.account.name, acct.account.legal_name, acct.account.contact_name, acct.account.phone, acct.account.address, acct.account.area, acct.account.tier],
      ['Hotel Seri Pantai', 'Seri Pantai Hospitality Sdn. Bhd. (201501012345)', 'Puan Aisyah Rahman', '04-2611234', '1 Jalan Pantai, 10450 George Town, Pulau Pinang', 'George Town, Pulau Pinang', 'tier2'],
    );
    assert.match(acct.account.source ?? '', /^Kad nama · MIHAS 2026$/);
    assert.deepEqual(JSON.parse(acct.account.socials ?? '{}'), { instagram: '@seripantai' });
    assert.deepEqual(acct.cards.map((c) => c.id), [card.id], 'the account shows its card');
    assert.equal(call('POST', `/cards/${card.id}/save`, { industry: 'other' }).status, 409, 'saved once');
    assert.equal(call('PATCH', `/cards/${card.id}`, { reading: reading() }).status, 409);

    // The same person on a second card is recognised.
    const again = ok<CardRow>('POST', '/cards', { front: 'idb:0123456789abcdef' });
    ok('PATCH', `/cards/${again.id}`, { reading: reading({ phones: [{ number: '0123456789', kind: 'mobile' }], emails: [] }) });
    const detail = ok<CardDetail>('GET', `/cards/${again.id}`);
    assert.deepEqual(detail.matches.map((m) => [m.lead_id, m.reason]), [[saved.lead_id, 'phone']]);

    const list = ok<Paged<CardRow>>('GET', '/cards', undefined, { search: 'Seri Pantai' });
    assert.equal(list.total, 2);
    assert.equal(ok<Paged<CardRow>>('GET', '/cards', undefined, { status: 'open' }).total, 1);
  });

  it('completes an existing lead instead of creating a duplicate', () => {
    const { call, ok } = setup();
    const lead = ok<LeadRow>('POST', '/leads', { name: 'Encik Lim', company: 'Lim Trading', segment: 'smb', region: 'southern', channel: 'referral', industry: 'other' });
    const card = ok<CardRow>('POST', '/cards', { front: 'idb:aaaaaaaa-bbbb-cccc' });
    ok('PATCH', `/cards/${card.id}`, { fields: { name: 'Lim Ah Kow', company: 'Lim Trading', phones: [{ number: '07-4321234', kind: 'office' }], emails: ['lim@limtrading.my'] } });
    const detail = ok<CardDetail>('GET', `/cards/${card.id}`);
    assert.deepEqual(detail.matches.map((m) => [m.lead_id, m.reason]), [[lead.id, 'company']]);
    const res = ok<CardSaveResult>('POST', `/cards/${card.id}/save`, { industry: 'other', lead_id: lead.id });
    assert.equal(res.created, false);
    const after = ok<LeadRow>('GET', `/leads/${lead.id}`);
    assert.deepEqual([after.name, after.phone, after.email, after.region], ['Encik Lim', '07-4321234', 'lim@limtrading.my', 'southern'], 'only empty fields are filled');
    assert.ok(after.account_id, 'an account is made for it');
    assert.equal(call('POST', '/cards', { front: 'idb:x' }).status, 400);
  });

  it('needs a name or a company, and deleting a card removes its photos', () => {
    const { db, call, ok } = setup();
    const front = `img:${putImage(db, JPEG, 'image/jpeg', TODAY)}`;
    const thumb = `img:${putImage(db, JPEG, 'image/jpeg', TODAY)}`;
    const card = ok<CardRow>('POST', '/cards', { front, thumb });
    ok('PATCH', `/cards/${card.id}`, { status: 'failed', error: 'kabur' });
    assert.equal(ok<CardDetail>('GET', `/cards/${card.id}`).card.status, 'failed');
    const res = call<{ details: { fields: Record<string, string> } }>('POST', `/cards/${card.id}/save`, { industry: 'other', fields: { phones: [{ number: '0123456789' }] } });
    assert.equal(res.body.details.fields.name, 'required');
    assert.equal(call('DELETE', `/cards/${card.id}`).status, 204);
    assert.equal((db.prepare('SELECT COUNT(*) AS n FROM images').get() as { n: number }).n, 0);
    assert.equal(call('GET', `/cards/${card.id}`).status, 404);
  });
});

describe('reading a card with Claude', () => {
  const answer = {
    is_business_card: true,
    confidence: 'medium',
    category: 'kafe_premium_steak_bbq',
    name: 'Mr. Tan Wei Ming',
    title: 'Owner',
    company: 'Steak Lab',
    legal_name: null,
    phones: [{ number: '019 888 7777', kind: 'mobile' }],
    emails: ['hello@steaklab.my'],
    website: null,
    address: null,
    city: 'Petaling Jaya',
    state: 'Selangor',
    postcode: null,
    country: null,
    facebook: null,
    instagram: null,
    linkedin: null,
    tiktok: null,
    other: 'Dry-aged beef',
  };
  const categories = [
    { key: 'kafe_premium_steak_bbq', name: 'Kafe Premium', description: null, business: 'Daging' },
    { key: 'other', name: 'Lain-lain', description: null, business: null },
  ];

  function fake(replies: { stop_reason: string; text?: string }[]) {
    const calls: Record<string, unknown>[] = [];
    const client = {
      beta: {
        messages: {
          create: async (params: Record<string, unknown>) => {
            calls.push(params);
            const r = replies[Math.min(calls.length - 1, replies.length - 1)];
            return { stop_reason: r.stop_reason, model: params.model, content: r.text === undefined ? [] : [{ type: 'text', text: r.text }], usage: { input_tokens: 1, output_tokens: 1 } };
          },
        },
      },
    } as unknown as Anthropic;
    return { client, calls };
  }

  it('sends the photos with the schema and returns clean fields', async () => {
    const { client, calls } = fake([{ stop_reason: 'end_turn', text: JSON.stringify(answer) }]);
    const r = await readCard({ client, images: [{ media_type: 'image/jpeg', data: 'AAAA' }, { media_type: 'image/jpeg', data: 'BBBB' }], categories });
    assert.equal(r.fields.phones[0].number, '019-8887777');
    assert.equal(r.category, 'kafe_premium_steak_bbq');
    assert.equal(r.confidence, 'medium');
    const p = calls[0] as { model: string; messages: { content: { type: string }[] }[]; output_config: { effort: string; format: { type: string; schema: { properties: Record<string, unknown> } } }; fallbacks: string };
    assert.equal(p.model, 'claude-opus-5-6');
    assert.deepEqual(p.messages[0].content.map((b) => b.type), ['image', 'image', 'text']);
    assert.equal(p.output_config.format.type, 'json_schema');
    assert.equal(p.output_config.effort, 'low');
    assert.equal(p.fallbacks, 'default');
    assert.deepEqual(Object.keys(p.output_config.format.schema.properties).sort(), Object.keys(cardSchema(['a']).properties as object).sort());
  });

  it('tries again when the answer does not match the schema, and reports refusals', async () => {
    const twice = fake([{ stop_reason: 'schema_enforcement_failed' }, { stop_reason: 'end_turn', text: JSON.stringify({ ...answer, category: 'not_a_category' }) }]);
    const r = await readCard({ client: twice.client, images: [{ media_type: 'image/jpeg', data: 'AAAA' }], categories });
    assert.equal(twice.calls.length, 2);
    assert.equal(r.category, null, 'unknown categories are dropped');
    const refused = fake([{ stop_reason: 'refusal' }]);
    await assert.rejects(() => readCard({ client: refused.client, images: [{ media_type: 'image/jpeg', data: 'A' }], categories }), (e: unknown) => e instanceof CardReadError && e.code === 'refused');
    const notACard = fake([{ stop_reason: 'end_turn', text: JSON.stringify({ ...answer, is_business_card: false }) }]);
    const n = await readCard({ client: notACard.client, images: [{ media_type: 'image/jpeg', data: 'A' }], categories });
    assert.deepEqual([n.is_card, n.fields.name, n.fields.phones.length], [false, null, 0]);
  });

  it('makes a vCard for the phone', () => {
    const v = toVCard(reading().fields, { note: 'MIHAS 2026' });
    assert.match(v, /^BEGIN:VCARD\r\nVERSION:3\.0\r\nFN:Puan Aisyah Rahman\r\n/);
    assert.match(v, /TEL;TYPE=CELL:012-3456789/);
    assert.match(v, /TEL;TYPE=WORK,FAX:04-2611235/);
    assert.match(v, /EMAIL;TYPE=INTERNET:aisyah@seripantai\.com\.my/);
    assert.match(v, /ADR;TYPE=WORK:;;1 Jalan Pantai\\, 10450 George Town\\, Pulau Pinang;George Town;Pulau Pinang;10450;Malaysia/);
    assert.match(v, /NOTE:MIHAS 2026\r\nEND:VCARD$/);
  });
});
