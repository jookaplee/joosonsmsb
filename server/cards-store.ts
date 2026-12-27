// Business cards: a photo becomes a card, Claude's reading is stored on it, a
// person reviews it and saves it as a lead (with its account) or completes an
// existing lead. Photos themselves live in images-store (server) or the device.

import { tx, type Db } from './schema.ts';
import { HttpError, intParam, str, validateBody, type Query, type Schema } from './http.ts';
import { CHANNELS, REGIONS, SEGMENTS, type Region, type Segment } from '../shared/constants.ts';
import { CARD_STATUSES, hasIdentity, normalizeCardFields, officePhone, phoneKey, primaryPhone, type CardFields, type CardReading, type CardStatus, type CategoryHint } from '../shared/cards.ts';
import { nameKey } from '../shared/agent.ts';
import { regionOf } from '../shared/regions.ts';
import { checkCategory, leadBusiness } from './categories-store.ts';
import { deleteImageRefs } from './images-store.ts';
import type { Card, CardDetail, CardMatch, CardRow, CardSaveResult, CardSummary, Paged } from '../shared/types.ts';

const REF = /^(img:\d{1,12}|idb:[A-Za-z0-9-]{8,64})$/;

const CARD_ROW_SQL = `
  SELECT c.*, l.name AS lead_name, l.status AS lead_status, a.name AS account_name
  FROM cards c
  LEFT JOIN leads l ON l.id = c.lead_id
  LEFT JOIN accounts a ON a.id = c.account_id`;

type CardDb = Omit<CardRow, 'fields'> & { fields: string | null };

const parse = (r: CardDb): CardRow => {
  let fields: CardFields | null = null;
  try {
    fields = r.fields ? normalizeCardFields(JSON.parse(r.fields)) : null;
  } catch {
    fields = null;
  }
  return { ...r, fields };
};

export function getCard(db: Db, id: number): CardRow {
  const row = db.prepare(`${CARD_ROW_SQL} WHERE c.id = ?`).get(id) as CardDb | undefined;
  if (!row) throw new HttpError(404, 'Card not found');
  return parse(row);
}

const like = (v: string) => `%${v.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

/** Cards, newest first. Filters: status (or "open" = not saved yet), search, account. */
export function listCards(db: Db, q: Query): Paged<CardRow> {
  const where: string[] = [];
  const params: (string | number)[] = [];
  const status = str(q, 'status');
  if (status === 'open') where.push(`c.status <> 'saved'`);
  else if (status) {
    if (!CARD_STATUSES.includes(status as CardStatus)) throw new HttpError(400, 'Invalid value for "status"');
    where.push('c.status = ?');
    params.push(status);
  }
  const search = str(q, 'search');
  if (search) {
    where.push(`(c.fields LIKE ? ESCAPE '\\' OR c.source LIKE ? ESCAPE '\\' OR l.name LIKE ? ESCAPE '\\' OR a.name LIKE ? ESCAPE '\\')`);
    params.push(like(search), like(search), like(search), like(search));
  }
  const account = intParam(q, 'account', { min: 1 });
  if (account) {
    where.push('(c.account_id = ? OR l.account_id = ?)');
    params.push(account, account);
  }
  const page = intParam(q, 'page', { min: 1 }) ?? 1;
  const pageSize = intParam(q, 'pageSize', { min: 1, max: 500 }) ?? 30;
  const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const total = (db.prepare(`SELECT COUNT(*) AS n FROM cards c LEFT JOIN leads l ON l.id = c.lead_id LEFT JOIN accounts a ON a.id = c.account_id ${w}`).get(...params) as { n: number }).n;
  const rows = db.prepare(`${CARD_ROW_SQL} ${w} ORDER BY c.created_at DESC, c.id DESC LIMIT ? OFFSET ?`).all(...params, pageSize, (page - 1) * pageSize) as unknown as CardDb[];
  return { rows: rows.map(parse), total, page, pageSize };
}

export function cardSummary(db: Db, server: boolean): CardSummary {
  const counts = Object.fromEntries(CARD_STATUSES.map((s) => [s, 0])) as CardSummary['counts'];
  counts.total = 0;
  for (const r of db.prepare('SELECT status, COUNT(*) AS n FROM cards GROUP BY status').all() as { status: CardStatus; n: number }[]) {
    if (r.status in counts) counts[r.status] = r.n;
    counts.total += r.n;
  }
  return { counts, server };
}

/** Active categories Claude may suggest for a card (with their business). */
export function categoryHints(db: Db): CategoryHint[] {
  return db
    .prepare(
      `SELECT c.key, c.name, c.description, b.name AS business FROM lead_categories c
       LEFT JOIN businesses b ON b.id = c.business_id
       WHERE c.active = 1 AND (c.business_id IS NULL OR b.active = 1) ORDER BY c.sort, c.id`,
    )
    .all() as unknown as CategoryHint[];
}

const createSchema: Schema = {
  front: { type: 'string', required: true, maxLen: 80 },
  back: { type: 'string', nullable: true, maxLen: 80 },
  thumb: { type: 'string', nullable: true, maxLen: 80 },
  source: { type: 'string', nullable: true, maxLen: 120 },
};

const checkRef = (key: string, v: unknown) => {
  if (v != null && !REF.test(String(v))) throw new HttpError(400, 'Validation failed', { fields: { [key]: 'invalid' } });
};

export function createCard(db: Db, body: unknown, now: string, user?: string): CardRow {
  const data = validateBody(db, body, createSchema);
  for (const k of ['front', 'back', 'thumb'] as const) checkRef(k, data[k]);
  const res = db
    .prepare(`INSERT INTO cards (status, front, back, thumb, source, created_by, created_at) VALUES ('new', ?, ?, ?, ?, ?, ?)`)
    .run(data.front, data.back ?? null, data.thumb ?? null, data.source ?? null, user ?? null, now);
  return getCard(db, Number(res.lastInsertRowid));
}

/**
 * Updates a card: Claude's reading (`reading`), the reviewer's edits (`fields`,
 * `source`), or its progress (`status`: reading / failed with `error`).
 */
export function updateCard(db: Db, id: number, body: unknown, now: string): CardRow {
  const prev = getCard(db, id);
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const set: Record<string, string | number | null> = {};
  if (b.reading !== undefined) {
    if (prev.status === 'saved') throw new HttpError(409, 'This card is already saved', undefined, 'card_saved');
    const r = (b.reading && typeof b.reading === 'object' ? b.reading : {}) as Partial<CardReading>;
    const keys = (db.prepare('SELECT key FROM lead_categories').all() as { key: string }[]).map((c) => c.key);
    set.fields = JSON.stringify(normalizeCardFields(r.fields));
    set.confidence = r.confidence === 'high' || r.confidence === 'medium' || r.confidence === 'low' ? r.confidence : null;
    set.category = typeof r.category === 'string' && keys.includes(r.category) ? r.category : null;
    set.is_card = r.is_card === false ? 0 : 1;
    set.model = typeof r.model === 'string' ? r.model.slice(0, 60) : null;
    set.status = 'read';
    set.error = null;
    set.read_at = now;
  }
  if (b.fields !== undefined) {
    set.fields = JSON.stringify(normalizeCardFields(b.fields));
    if (prev.status === 'new' || prev.status === 'failed') set.status = 'read';
  }
  if (b.source !== undefined) {
    const s = typeof b.source === 'string' ? b.source.replace(/\s+/g, ' ').trim().slice(0, 120) : '';
    set.source = s || null;
  }
  if (b.status !== undefined && b.reading === undefined) {
    if (b.status !== 'reading' && b.status !== 'failed' && b.status !== 'new') throw new HttpError(400, 'Validation failed', { fields: { status: 'invalid' } });
    if (prev.status === 'saved') throw new HttpError(409, 'This card is already saved', undefined, 'card_saved');
    set.status = b.status;
    set.error = b.status === 'failed' ? (typeof b.error === 'string' ? b.error.slice(0, 300) : 'Could not read the card') : null;
  }
  const cols = Object.keys(set);
  if (cols.length) db.prepare(`UPDATE cards SET ${cols.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`).run(...Object.values(set), id);
  return getCard(db, id);
}

export function deleteCard(db: Db, id: number): void {
  const card = getCard(db, id);
  tx(db, () => {
    db.prepare('DELETE FROM cards WHERE id = ?').run(id);
    deleteImageRefs(db, [card.front, card.back, card.thumb]);
  });
}

/** Existing leads that look like the person or company on the card. */
export function cardMatches(db: Db, f: CardFields | null, exceptLead?: number | null): CardMatch[] {
  if (!f) return [];
  const phones = new Set(f.phones.map((p) => phoneKey(p.number)).filter((k): k is string => !!k));
  const emails = new Set(f.emails);
  const company = f.company ? nameKey(f.company) : '';
  const legal = f.legal_name ? nameKey(f.legal_name.replace(/\(.*?\)/g, '')) : '';
  if (!phones.size && !emails.size && !company && !legal) return [];
  const rows = db
    .prepare(
      `SELECT l.id AS lead_id, l.account_id, l.name, l.company, l.phone, l.email, l.status,
              a.phone AS account_phone, a.email AS account_email, a.name AS account_name, a.legal_name
       FROM leads l LEFT JOIN accounts a ON a.id = l.account_id`,
    )
    .all() as unknown as (CardMatch & { account_phone: string | null; account_email: string | null; account_name: string | null; legal_name: string | null })[];
  const out: CardMatch[] = [];
  const rank = { phone: 0, email: 1, company: 2 } as const;
  for (const r of rows) {
    if (r.lead_id === exceptLead) continue;
    let reason: CardMatch['reason'] | null = null;
    if ([r.phone, r.account_phone].some((p) => p && phones.has(phoneKey(p) ?? ''))) reason = 'phone';
    else if ([r.email, r.account_email].some((e) => e && emails.has(e.toLowerCase()))) reason = 'email';
    else {
      const names = [r.company, r.account_name, r.legal_name].filter(Boolean).map((n) => nameKey(n as string));
      if ((company && names.includes(company)) || (legal && names.includes(legal))) reason = 'company';
    }
    if (reason) out.push({ lead_id: r.lead_id, account_id: r.account_id, name: r.name, company: r.company, phone: r.phone, email: r.email, status: r.status, reason });
  }
  return out.sort((a, b) => rank[a.reason] - rank[b.reason] || b.lead_id - a.lead_id).slice(0, 5);
}

export function cardDetail(db: Db, id: number): CardDetail {
  const card = getCard(db, id);
  return { card, matches: card.status === 'saved' ? [] : cardMatches(db, card.fields, card.lead_id) };
}

const saveSchema: Schema = {
  industry: { type: 'string', required: true, maxLen: 60 },
  business_id: { type: 'ref', table: 'businesses', nullable: true },
  segment: { type: 'enum', values: SEGMENTS, nullable: true },
  region: { type: 'enum', values: REGIONS, nullable: true },
  channel: { type: 'enum', values: CHANNELS, nullable: true },
  owner_id: { type: 'ref', table: 'reps', nullable: true },
  lead_id: { type: 'ref', table: 'leads', nullable: true },
  source: { type: 'string', nullable: true, maxLen: 120 },
};

const TIER: Record<Segment, string> = { enterprise: 'tier1', midmarket: 'tier2', smb: 'tier3' };

function insert(db: Db, table: string, data: Record<string, string | number | null>): number {
  const cols = Object.keys(data);
  const res = db.prepare(`INSERT INTO ${table} (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`).run(...Object.values(data));
  return Number(res.lastInsertRowid);
}

/** Fills only the empty columns of a row. */
function fillBlanks(db: Db, table: 'leads' | 'accounts', id: number, data: Record<string, string | null>) {
  const row = db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
  if (!row) return;
  const set = Object.entries(data).filter(([k, v]) => v && (row[k] === null || row[k] === undefined || row[k] === ''));
  if (set.length) db.prepare(`UPDATE ${table} SET ${set.map(([k]) => `${k} = ?`).join(', ')} WHERE id = ?`).run(...set.map(([, v]) => v as string), id);
}

/**
 * Saves a reviewed card: a new account and lead, or (with `lead_id`) completes
 * that lead and its account with what was empty. Body: `fields` (the reviewed
 * card), `industry` (category), optional `business_id`, `segment`, `region`,
 * `channel` (default "events"), `owner_id`, `source`.
 */
export function saveCard(db: Db, id: number, body: unknown, today: string, now: string): CardSaveResult {
  const card = getCard(db, id);
  if (card.status === 'saved') throw new HttpError(409, 'This card is already saved', undefined, 'card_saved');
  const data = validateBody(db, body, saveSchema);
  const f = normalizeCardFields((body as { fields?: unknown }).fields ?? card.fields);
  if (!hasIdentity(f)) throw new HttpError(400, 'Validation failed', { fields: { name: 'required' } });
  const cat = checkCategory(db, data.industry);
  const segment = (data.segment as Segment | null) ?? 'smb';
  const region = (data.region as Region | null) ?? regionOf(f.state ?? f.city ?? undefined, f.address ?? undefined);
  const source = (data.source as string | null) ?? card.source;
  const mobile = primaryPhone(f);
  const office = officePhone(f);
  const email = f.emails[0] ?? null;
  const socials = Object.fromEntries((['facebook', 'instagram', 'linkedin', 'tiktok'] as const).filter((k) => f[k]).map((k) => [k, f[k] as string]));
  const area = [f.city, f.state].filter(Boolean).join(', ') || null;
  const accountData = {
    legal_name: f.legal_name,
    contact_name: f.name,
    phone: office,
    website: f.website,
    address: f.address,
    email,
    area,
    socials: Object.keys(socials).length ? JSON.stringify(socials) : null,
  };
  return tx(db, () => {
    let leadId: number;
    let accountId: number;
    let created = false;
    const linked = data.lead_id as number | null;
    if (linked) {
      leadId = linked;
      const lead = db.prepare('SELECT account_id FROM leads WHERE id = ?').get(linked) as { account_id: number | null };
      fillBlanks(db, 'leads', leadId, { phone: mobile ?? office, email, title: f.title });
      if (lead.account_id) {
        accountId = lead.account_id;
        fillBlanks(db, 'accounts', accountId, accountData);
      } else {
        accountId = insert(db, 'accounts', {
          name: f.company ?? f.name ?? '',
          industry: cat.key,
          segment,
          region,
          employees: 0,
          owner_id: (data.owner_id as number | null) ?? null,
          tier: TIER[segment],
          created_at: today,
          source: `Kad nama${source ? ` · ${source}` : ''}`,
          ...accountData,
        });
        db.prepare('UPDATE leads SET account_id = ? WHERE id = ?').run(accountId, leadId);
      }
    } else {
      created = true;
      accountId = insert(db, 'accounts', {
        name: f.company ?? f.name ?? '',
        industry: cat.key,
        segment,
        region,
        employees: 0,
        owner_id: (data.owner_id as number | null) ?? null,
        tier: TIER[segment],
        created_at: today,
        source: `Kad nama${source ? ` · ${source}` : ''}`,
        ...accountData,
      });
      leadId = insert(db, 'leads', {
        name: f.name ?? f.company ?? '',
        email,
        phone: mobile ?? office,
        title: f.title,
        company: f.company ?? f.name ?? '',
        industry: cat.key,
        segment,
        region,
        channel: (data.channel as string | null) ?? 'events',
        campaign_id: null,
        status: 'new',
        // Met in person: warmer than a cold list.
        score: 45,
        owner_id: (data.owner_id as number | null) ?? null,
        account_id: accountId,
        created_at: today,
        business_id: leadBusiness(db, cat, data.business_id as number | null, null),
      });
    }
    db.prepare(`UPDATE cards SET status = 'saved', fields = ?, source = ?, lead_id = ?, account_id = ?, saved_at = ?, error = NULL WHERE id = ?`).run(
      JSON.stringify(f),
      source ?? null,
      leadId,
      accountId,
      now,
      id,
    );
    return { card: getCard(db, id), lead_id: leadId, account_id: accountId, created };
  });
}

/** Cards of an account (or of its leads), newest first. */
export function cardsForAccount(db: Db, accountId: number): CardRow[] {
  return (
    db.prepare(`${CARD_ROW_SQL} WHERE c.account_id = ? OR l.account_id = ? ORDER BY c.created_at DESC, c.id DESC`).all(accountId, accountId) as unknown as CardDb[]
  ).map(parse);
}

export type { Card };
