// Password protection for a prospect list published on a public page.
//
// The dataset is encrypted with AES-256-GCM under a key derived from a password
// (PBKDF2-SHA256), so only ciphertext is committed to the repository and served
// by GitHub Pages; the browser decrypts it after the password is entered.
// Uses Web Crypto, available both in Node 22+ and in browsers on HTTPS/localhost.

export interface SealedDataset {
  v: 1;
  kdf: 'PBKDF2-SHA256';
  iter: number;
  /** base64 */
  salt: string;
  /** base64 */
  iv: string;
  /** base64 ciphertext of the dataset JSON (UTF-8), GCM tag included */
  ct: string;
}

// Spelled via globalThis so the file type-checks with both DOM and Node typings.
type Subtle = typeof globalThis.crypto.subtle;
export type DatasetKey = Awaited<ReturnType<Subtle['importKey']>>;

/** OWASP 2023 guidance for PBKDF2-HMAC-SHA256. */
export const DEFAULT_ITERATIONS = 600_000;

function subtle(): Subtle {
  const s = globalThis.crypto?.subtle;
  if (!s) throw new Error('webcrypto_unavailable');
  return s;
}

const toB64 = (bytes: Uint8Array): string => {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
};
const fromB64 = (s: string): Uint8Array<ArrayBuffer> => {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
};

/** Case, spaces and dashes don't matter when typing the password. */
export function normalizePassword(p: string): string {
  return p.toLowerCase().replace(/[^a-z0-9]/g, '');
}

/** A random password that is easy to type on a phone, e.g. "k7mq-2vhx-9tnc-w4pr" (80 bits). */
export function generatePassword(groups = 4): string {
  const alphabet = 'abcdefghjkmnpqrstuvwxyz23456789'; // no 0/o, 1/l/i
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(groups * 4 * 2));
  const chars: string[] = [];
  for (let i = 0; chars.length < groups * 4 && i < bytes.length; i++) {
    // Rejection sampling keeps every character equally likely.
    if (bytes[i] < 256 - (256 % alphabet.length)) chars.push(alphabet[bytes[i] % alphabet.length]);
  }
  if (chars.length < groups * 4) return generatePassword(groups);
  return Array.from({ length: groups }, (_, g) => chars.slice(g * 4, g * 4 + 4).join('')).join('-');
}

export async function deriveKey(password: string, salt: Uint8Array<ArrayBuffer>, iterations: number): Promise<DatasetKey> {
  const material = await subtle().importKey('raw', new TextEncoder().encode(normalizePassword(password)), 'PBKDF2', false, ['deriveKey']);
  return subtle().deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations },
    material,
    { name: 'AES-GCM', length: 256 },
    true, // exportable, so a device can remember it instead of the password
    ['encrypt', 'decrypt'],
  );
}

export async function sealDataset(text: string, password: string, iterations = DEFAULT_ITERATIONS): Promise<SealedDataset> {
  if (normalizePassword(password).length < 12) throw new Error('password_too_short');
  const salt = globalThis.crypto.getRandomValues(new Uint8Array(16));
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(password, salt, iterations);
  const ct = new Uint8Array(await subtle().encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(text)));
  return { v: 1, kdf: 'PBKDF2-SHA256', iter: iterations, salt: toB64(salt), iv: toB64(iv), ct: toB64(ct) };
}

/** Rejects (OperationError) when the key is wrong or the data was altered. */
export async function openDataset(sealed: SealedDataset, key: DatasetKey): Promise<string> {
  const plain = await subtle().decrypt({ name: 'AES-GCM', iv: fromB64(sealed.iv) }, key, fromB64(sealed.ct));
  return new TextDecoder().decode(plain);
}

export function keyForPassword(sealed: SealedDataset, password: string): Promise<DatasetKey> {
  return deriveKey(password, fromB64(sealed.salt), sealed.iter);
}

export async function exportKey(key: DatasetKey): Promise<string> {
  return toB64(new Uint8Array(await subtle().exportKey('raw', key)));
}

export function importKey(b64: string): Promise<DatasetKey> {
  return subtle().importKey('raw', fromB64(b64), { name: 'AES-GCM' }, true, ['decrypt']);
}

export function isSealedDataset(v: unknown): v is SealedDataset {
  const s = v as SealedDataset;
  return !!s && s.v === 1 && s.kdf === 'PBKDF2-SHA256' && typeof s.salt === 'string' && typeof s.iv === 'string' && typeof s.ct === 'string' && Number.isInteger(s.iter) && s.iter > 0;
}

// ---------- Version 2: one sign-in per account ----------
//
// The dataset is encrypted once with a random data key. For every account the
// data key is wrapped (AES-GCM) under a key derived from that account's
// password, like the key slots of an encrypted disk: any listed account opens
// the data and no password is stored. Slot i belongs to account i of the
// account list, which is itself encrypted with the data key, so the public page
// shows no email address or phone number, not even as a hash (a phone number's
// hash is easy to reverse). Signing in tries the password on each slot and then
// checks the email or phone number typed against that slot's account.
// Accounts are fixed in the file: they cannot be removed or changed from the
// app, only by sealing again (`npm run seal`).

export type AccountRole = 'owner' | 'superuser' | 'admin' | 'staff';

export interface DatasetAccount {
  email: string;
  name: string;
  phone?: string;
  roles: AccountRole[];
  /** Fixed account: cannot be removed or changed from the app. */
  locked: boolean;
}

export interface SealedSlot {
  iter: number;
  /** base64 */
  salt: string;
  /** base64 */
  iv: string;
  /** base64: the data key, encrypted under the key derived from this account's password */
  key: string;
}

export interface SealedDatasetV2 {
  v: 2;
  kdf: 'PBKDF2-SHA256';
  /** base64 */
  iv: string;
  /** base64 ciphertext of the dataset JSON under the data key, GCM tag included */
  ct: string;
  /** One per account, in the order of the account list. */
  slots: SealedSlot[];
  /** The accounts (DatasetAccount[] JSON), encrypted under the data key. */
  people: { iv: string; ct: string };
}

export type AnySealedDataset = SealedDataset | SealedDatasetV2;

export const normalizeEmail = (email: string): string => email.trim().toLowerCase();

/** Malaysian numbers in local form: "+60 12-345 6789" and "012-3456789" both give "0123456789". */
export function normalizePhone(phone: string): string {
  const d = phone.replace(/\D/g, '');
  return d.startsWith('60') && d.length >= 11 ? `0${d.slice(2)}` : d;
}

/** What a person types to sign in: an email address or a phone number. */
export const normalizeLogin = (login: string): string => (login.includes('@') ? normalizeEmail(login) : normalizePhone(login));

/** Whether a sign-in name (normalized) is this account's email or phone number. */
export function loginMatches(account: DatasetAccount, login: string): boolean {
  if (!login) return false;
  if (login.includes('@')) return normalizeEmail(account.email) === login;
  return login.length >= 9 && !!account.phone && normalizePhone(account.phone) === login;
}

/** Account passwords are case-sensitive; only spaces around them are ignored. */
const accountPassword = (p: string): string => p.normalize('NFC').trim();

async function passwordKey(password: string, salt: Uint8Array<ArrayBuffer>, iterations: number): Promise<DatasetKey> {
  const material = await subtle().importKey('raw', new TextEncoder().encode(accountPassword(password)), 'PBKDF2', false, ['deriveKey']);
  return subtle().deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

async function encryptText(key: DatasetKey, text: string): Promise<{ iv: string; ct: string }> {
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await subtle().encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(text)));
  return { iv: toB64(iv), ct: toB64(ct) };
}

async function decryptText(key: DatasetKey, box: { iv: string; ct: string }): Promise<string> {
  return new TextDecoder().decode(await subtle().decrypt({ name: 'AES-GCM', iv: fromB64(box.iv) }, key, fromB64(box.ct)));
}

/**
 * Seals `text` so that each account opens it with its own email (or phone
 * number) and password. Passwords need 12+ characters.
 */
export async function sealDatasetForAccounts(
  text: string,
  accounts: (DatasetAccount & { password: string })[],
  iterations = DEFAULT_ITERATIONS,
): Promise<SealedDatasetV2> {
  if (!accounts.length) throw new Error('no_accounts');
  const emails = new Set<string>();
  const phones = new Set<string>();
  for (const a of accounts) {
    const email = normalizeEmail(a.email);
    if (!/^[^\s@]+@[^\s@]+$/.test(email)) throw new Error(`bad_email:${a.email}`);
    if (emails.has(email)) throw new Error(`duplicate_email:${email}`);
    emails.add(email);
    if (a.phone?.trim()) {
      const phone = normalizePhone(a.phone);
      if (phone.length < 9) throw new Error(`bad_phone:${email}`);
      if (phones.has(phone)) throw new Error(`duplicate_phone:${phone}`);
      phones.add(phone);
    }
    if (accountPassword(a.password).length < 12) throw new Error(`password_too_short:${email}`);
  }
  const raw = globalThis.crypto.getRandomValues(new Uint8Array(32));
  const dataKey = await subtle().importKey('raw', raw, { name: 'AES-GCM' }, false, ['encrypt']);
  const data = await encryptText(dataKey, text);
  const people: DatasetAccount[] = accounts.map((a) => ({
    email: normalizeEmail(a.email),
    name: a.name?.trim() || normalizeEmail(a.email),
    ...(a.phone?.trim() ? { phone: normalizePhone(a.phone) } : {}),
    roles: [...a.roles],
    locked: !!a.locked,
  }));
  const slots: SealedSlot[] = [];
  for (const a of accounts) {
    const salt = globalThis.crypto.getRandomValues(new Uint8Array(16));
    const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
    const wrap = await passwordKey(a.password, salt, iterations);
    const key = new Uint8Array(await subtle().encrypt({ name: 'AES-GCM', iv }, wrap, raw));
    slots.push({ iter: iterations, salt: toB64(salt), iv: toB64(iv), key: toB64(key) });
  }
  return { v: 2, kdf: 'PBKDF2-SHA256', ...data, slots, people: await encryptText(dataKey, JSON.stringify(people)) };
}

async function readPeople(sealed: SealedDatasetV2, key: DatasetKey): Promise<DatasetAccount[]> {
  try {
    const v: unknown = JSON.parse(await decryptText(key, sealed.people));
    return Array.isArray(v) ? (v as DatasetAccount[]) : [];
  } catch {
    return [];
  }
}

/** Opens a v2 dataset with a data key (a fresh sign-in or one a device remembered). Rejects when the key does not fit. */
export async function openDatasetV2(sealed: SealedDatasetV2, key: DatasetKey): Promise<{ text: string; people: DatasetAccount[] }> {
  const text = await decryptText(key, sealed);
  return { text, people: await readPeople(sealed, key) };
}

async function unwrapSlot(slot: SealedSlot, password: string): Promise<DatasetKey | null> {
  try {
    const wrap = await passwordKey(password, fromB64(slot.salt), slot.iter);
    const raw = new Uint8Array(await subtle().decrypt({ name: 'AES-GCM', iv: fromB64(slot.iv) }, wrap, fromB64(slot.key)));
    return await subtle().importKey('raw', raw, { name: 'AES-GCM' }, true, ['decrypt']);
  } catch {
    return null;
  }
}

/**
 * Signs in to a v2 dataset with an email address or phone number and a
 * password. Null when no account has both.
 */
export async function openWithAccount(
  sealed: SealedDatasetV2,
  login: string,
  password: string,
): Promise<{ key: DatasetKey; text: string; account: DatasetAccount } | null> {
  const want = normalizeLogin(login);
  if (!want) return null;
  for (let i = 0; i < sealed.slots.length; i++) {
    const key = await unwrapSlot(sealed.slots[i], password);
    if (!key) continue;
    const account = (await readPeople(sealed, key))[i];
    if (account && loginMatches(account, want)) return { key, text: await decryptText(key, sealed), account };
  }
  return null;
}

/**
 * Opens either version with a password alone (the server's DATASET_PASSWORD,
 * `npm run seal` re-keying): for v2, any account's password. Rejects when it does not fit.
 */
export async function openWithPassword(sealed: AnySealedDataset, password: string): Promise<string> {
  if (sealed.v === 1) return openDataset(sealed, await keyForPassword(sealed, password));
  for (const slot of sealed.slots) {
    const key = await unwrapSlot(slot, password);
    if (key) return (await openDatasetV2(sealed, key)).text;
  }
  throw new Error('wrong_password');
}

export function isSealedDatasetV2(v: unknown): v is SealedDatasetV2 {
  const s = v as SealedDatasetV2;
  return (
    !!s &&
    s.v === 2 &&
    s.kdf === 'PBKDF2-SHA256' &&
    typeof s.iv === 'string' &&
    typeof s.ct === 'string' &&
    !!s.people &&
    typeof s.people.iv === 'string' &&
    typeof s.people.ct === 'string' &&
    Array.isArray(s.slots) &&
    s.slots.length > 0 &&
    s.slots.every((x) => !!x && typeof x.salt === 'string' && typeof x.iv === 'string' && typeof x.key === 'string' && Number.isInteger(x.iter) && x.iter > 0)
  );
}

export const isAnySealedDataset = (v: unknown): v is AnySealedDataset => isSealedDataset(v) || isSealedDatasetV2(v);
