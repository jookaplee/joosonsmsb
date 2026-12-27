// Business cards: what Claude reads from a card photo, how it is cleaned, and
// how it becomes a lead and an account. Shared by the server, the browser
// build and the scan screens.

import { cleanUrl, formatPhone, normPhone } from './agent.ts';

export const CARD_STATUSES = ['new', 'reading', 'read', 'saved', 'failed'] as const;
export type CardStatus = (typeof CARD_STATUSES)[number];

export const PHONE_KINDS = ['mobile', 'office', 'fax', 'other'] as const;
export type PhoneKind = (typeof PHONE_KINDS)[number];

export const CARD_CONFIDENCE = ['high', 'medium', 'low'] as const;
export type CardConfidence = (typeof CARD_CONFIDENCE)[number];

export interface CardPhone {
  number: string;
  kind: PhoneKind;
}

/** Everything printed on a card, cleaned. */
export interface CardFields {
  /** The person. */
  name: string | null;
  title: string | null;
  /** Trading or brand name. */
  company: string | null;
  /** Registered name with its suffix and registration number when printed. */
  legal_name: string | null;
  phones: CardPhone[];
  emails: string[];
  website: string | null;
  address: string | null;
  city: string | null;
  state: string | null;
  postcode: string | null;
  country: string | null;
  facebook: string | null;
  instagram: string | null;
  linkedin: string | null;
  tiktok: string | null;
  /** Other useful printed text: products or services, tagline, name in Chinese/Jawi. */
  other: string | null;
}

/** One reading of a card by Claude. */
export interface CardReading {
  fields: CardFields;
  is_card: boolean;
  confidence: CardConfidence;
  /** Suggested lead category key (from the list given), or null. */
  category: string | null;
  model: string;
}

/** A photo sent to Claude. */
export interface CardImage {
  media_type: 'image/jpeg' | 'image/png' | 'image/webp';
  /** Base64, no data: prefix. */
  data: string;
}

/** A lead category Claude may suggest. */
export interface CategoryHint {
  key: string;
  name: string;
  description: string | null;
  business: string | null;
}

export const EMPTY_FIELDS: CardFields = {
  name: null,
  title: null,
  company: null,
  legal_name: null,
  phones: [],
  emails: [],
  website: null,
  address: null,
  city: null,
  state: null,
  postcode: null,
  country: null,
  facebook: null,
  instagram: null,
  linkedin: null,
  tiktok: null,
  other: null,
};

const TEXT_FIELDS = ['name', 'title', 'company', 'legal_name', 'website', 'address', 'city', 'state', 'postcode', 'country', 'facebook', 'instagram', 'linkedin', 'tiktok', 'other'] as const;
const MAX: Record<(typeof TEXT_FIELDS)[number], number> = {
  name: 120,
  title: 120,
  company: 200,
  legal_name: 200,
  website: 200,
  address: 300,
  city: 80,
  state: 80,
  postcode: 12,
  country: 60,
  facebook: 200,
  instagram: 200,
  linkedin: 200,
  tiktok: 200,
  other: 400,
};

const text = (v: unknown, max: number): string | null => {
  if (typeof v !== 'string') return null;
  const s = v.replace(/\s+/g, ' ').trim();
  return s ? s.slice(0, max) : null;
};

const EMAIL = /^[^\s@<>()"',;]+@[^\s@<>()"',;]+\.[a-z]{2,}$/i;

/** Phone digits for comparing numbers: Malaysian numbers as 0xxxxxxxxx, others as all digits. */
export function phoneKey(v: string | null | undefined): string | null {
  if (!v) return null;
  const my = normPhone(v);
  if (my) return my;
  const d = String(v).replace(/\D/g, '');
  return d.length >= 7 ? d : null;
}

/** Malaysian numbers in the dashboard's format (012-3456789); others as printed. */
export function tidyPhone(v: string): string {
  const my = normPhone(v);
  return my ? formatPhone(my) : v.replace(/\s+/g, ' ').trim();
}

/** Cleans card fields from Claude or from the review form. Never throws. */
export function normalizeCardFields(input: unknown): CardFields {
  const o = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const out: CardFields = { ...EMPTY_FIELDS, phones: [], emails: [] };
  for (const k of TEXT_FIELDS) out[k] = text(o[k], MAX[k]);
  out.website = out.website ? (cleanUrl(out.website) ?? out.website) : null;
  const seen = new Set<string>();
  for (const raw of Array.isArray(o.phones) ? o.phones.slice(0, 8) : []) {
    const p = (raw && typeof raw === 'object' ? raw : { number: raw }) as Record<string, unknown>;
    const number = text(p.number, 40);
    const key = phoneKey(number);
    if (!number || !key || seen.has(key)) continue;
    seen.add(key);
    const kind = PHONE_KINDS.includes(p.kind as PhoneKind) ? (p.kind as PhoneKind) : normPhone(number)?.startsWith('01') ? 'mobile' : 'other';
    out.phones.push({ number: tidyPhone(number), kind });
  }
  for (const raw of Array.isArray(o.emails) ? o.emails.slice(0, 6) : []) {
    const e = text(raw, 120)?.toLowerCase().replace(/^mailto:/, '');
    if (e && EMAIL.test(e) && !out.emails.includes(e)) out.emails.push(e);
  }
  return out;
}

/** The number to WhatsApp or call first: a mobile, else any number that isn't a fax. */
export function primaryPhone(f: CardFields): string | null {
  return (f.phones.find((p) => p.kind === 'mobile') ?? f.phones.find((p) => p.kind !== 'fax'))?.number ?? null;
}

/** The company line: an office number, else the main number. */
export function officePhone(f: CardFields): string | null {
  return f.phones.find((p) => p.kind === 'office')?.number ?? primaryPhone(f);
}

export const cardTitle = (f: CardFields | null | undefined): string => f?.name ?? f?.company ?? '';

/** True when the card has something to save. */
export const hasIdentity = (f: CardFields) => !!(f.name || f.company);

// ---------- Claude ----------

export const CARD_MODEL = 'claude-opus-5-6';

export const CARD_SYSTEM = `You read photos of business cards for the B2B sales team of JOOSONS, a Malaysian group of businesses, and return the card's details exactly as printed.

Rules:
- Use only what is printed on the card (the photos are the front and, when given, the back of the same card). Never guess or complete missing details: use null or an empty list.
- name: the person's name as printed, keeping titles such as Dato', Datin, Tan Sri, Dr, Ir or Haji.
- company: the trading or brand name. legal_name: the registered name with its suffix (Sdn. Bhd., Bhd., Enterprise, PLT, Trading) and the registration number when printed, e.g. "Sinar Maju Sdn. Bhd. (201901012345)".
- phones: every number with its kind: "mobile" for Malaysian 01x numbers or numbers labelled H/P, HP, Mobile, Bimbit or WhatsApp; "office" for numbers labelled Tel, T, Office, Pejabat and landlines (03-, 04-, 05-, 06-, 07-, 08x-, 09-); "fax" for Fax/Faks; "other" otherwise. Copy the digits exactly; keep a country code only if printed.
- emails: every e-mail address, in lower case.
- website, facebook, instagram, linkedin, tiktok: as printed (URL or handle).
- address: the full postal address on one line. Also split out city, state (the Malaysian state or federal territory), postcode and country when printed.
- other: a short line of other useful printed text: products or services, tagline, branch or department, the name in Chinese or Jawi.
- category: the best matching category of our customers from the list in the message, or null when none fits or no list is given.
- is_business_card: false when the photo is not a business card; then leave every field empty.
- confidence: "high" when every field is clearly legible, "medium" when some are uncertain, "low" when the photo is blurred, dark or cut off.`;

const nstr = { anyOf: [{ type: 'string' }, { type: 'null' }] };

/** JSON schema of Claude's answer (structured output), with the category keys allowed. */
export function cardSchema(categoryKeys: string[]): Record<string, unknown> {
  const props: Record<string, unknown> = {
    is_business_card: { type: 'boolean' },
    confidence: { type: 'string', enum: [...CARD_CONFIDENCE] },
    category: categoryKeys.length ? { anyOf: [{ type: 'string', enum: categoryKeys }, { type: 'null' }] } : { type: 'null' },
    phones: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['number', 'kind'],
        properties: { number: { type: 'string' }, kind: { type: 'string', enum: [...PHONE_KINDS] } },
      },
    },
    emails: { type: 'array', items: { type: 'string' } },
  };
  for (const k of TEXT_FIELDS) props[k] = nstr;
  return { type: 'object', additionalProperties: false, required: Object.keys(props), properties: props };
}

/** The text that goes with the photos. */
export function cardPrompt(categories: CategoryHint[]): string {
  const list = categories.length
    ? categories.map((c) => `- ${c.key}: ${c.name}${c.description ? ` (${c.description})` : ''}${c.business ? ` [${c.business}]` : ''}`).join('\n')
    : '(none)';
  return `Our customer categories:\n${list}\n\nRead this business card.`;
}

/** Claude's JSON answer -> a reading (unknown categories dropped). */
export function toCardReading(raw: unknown, model: string, categoryKeys: string[]): CardReading {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const isCard = o.is_business_card !== false;
  return {
    fields: isCard ? normalizeCardFields(o) : { ...EMPTY_FIELDS, phones: [], emails: [] },
    is_card: isCard,
    confidence: CARD_CONFIDENCE.includes(o.confidence as CardConfidence) ? (o.confidence as CardConfidence) : 'low',
    category: typeof o.category === 'string' && categoryKeys.includes(o.category) ? o.category : null,
    model,
  };
}

// ---------- Sharing a contact ----------

const vEsc = (s: string) => s.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/([,;])/g, '\\$1');

/** A vCard 3.0 (saves the person into the phone's contacts). */
export function toVCard(f: CardFields, extra: { note?: string | null } = {}): string {
  const lines = ['BEGIN:VCARD', 'VERSION:3.0'];
  const fn = f.name ?? f.company ?? '';
  lines.push(`FN:${vEsc(fn)}`);
  if (f.name) {
    const parts = f.name.split(' ');
    const last = parts.length > 1 ? parts.pop()! : '';
    lines.push(`N:${vEsc(last)};${vEsc(parts.join(' '))};;;`);
  } else lines.push('N:;;;;');
  if (f.company || f.legal_name) lines.push(`ORG:${vEsc(f.company ?? f.legal_name ?? '')}`);
  if (f.title) lines.push(`TITLE:${vEsc(f.title)}`);
  for (const p of f.phones) {
    const type = p.kind === 'mobile' ? 'CELL' : p.kind === 'office' ? 'WORK,VOICE' : p.kind === 'fax' ? 'WORK,FAX' : 'VOICE';
    lines.push(`TEL;TYPE=${type}:${p.number}`);
  }
  for (const e of f.emails) lines.push(`EMAIL;TYPE=INTERNET:${e}`);
  if (f.website) lines.push(`URL:${f.website}`);
  if (f.address || f.city || f.state || f.postcode || f.country) {
    lines.push(`ADR;TYPE=WORK:;;${vEsc(f.address ?? '')};${vEsc(f.city ?? '')};${vEsc(f.state ?? '')};${vEsc(f.postcode ?? '')};${vEsc(f.country ?? '')}`);
  }
  const note = [extra.note, f.other].filter(Boolean).join(' · ');
  if (note) lines.push(`NOTE:${vEsc(note)}`);
  lines.push('END:VCARD');
  return lines.join('\r\n');
}
