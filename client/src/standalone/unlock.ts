// Opens a password-protected prospect list embedded in the page
// (<script id="crm-dataset-sealed">, see `npm run seal`): with one password
// (version 1) or by signing in with an account's email and password
// (version 2). The decrypted data only ever lives in this tab's memory; a
// device that should remember the sign-in keeps the AES key (never the
// password) in localStorage, or in sessionStorage for this visit only.
import {
  exportKey,
  importKey,
  isAnySealedDataset,
  keyForPassword,
  normalizeEmail,
  openDataset,
  openDatasetV2,
  openWithAccount,
  type AnySealedDataset,
  type DatasetAccount,
  type SealedDataset,
  type SealedDatasetV2,
} from '../../../shared/dataset-crypto.ts';

const KEY = 'joosons.datasetKey';

let unlocked: string | null = null;
let account: DatasetAccount | null = null;

/** The decrypted dataset JSON, once the page has been unlocked. */
export function unlockedDataset(): string | null {
  return unlocked;
}

/** The account signed in, for a list sealed for accounts (version 2). */
export function currentAccount(): DatasetAccount | null {
  return account;
}

/** The sealed dataset embedded in the page, if any. */
export function sealedDataset(): AnySealedDataset | null {
  const doc = (globalThis as { document?: { getElementById(id: string): { textContent: string | null } | null } }).document;
  const text = doc?.getElementById('crm-dataset-sealed')?.textContent;
  if (!text) return null;
  try {
    const v: unknown = JSON.parse(text);
    return isAnySealedDataset(v) ? v : null;
  } catch {
    return null;
  }
}

function storages(): Storage[] {
  const out: Storage[] = [];
  try {
    out.push(localStorage);
  } catch {
    /* blocked */
  }
  try {
    out.push(sessionStorage);
  } catch {
    /* blocked */
  }
  return out;
}

interface SavedKey {
  /** 2: a data key of a list sealed for accounts, with the email that signed in. */
  v?: 2;
  salt?: string;
  key?: string;
  email?: string;
}

/** Tries a key this device remembered. False when there is none or it no longer fits. */
export async function unlockWithSavedKey(sealed: AnySealedDataset): Promise<boolean> {
  for (const s of storages()) {
    try {
      const raw = s.getItem(KEY);
      if (!raw) continue;
      const saved = JSON.parse(raw) as SavedKey;
      if (!saved.key) throw new Error('no key');
      if (sealed.v === 1) {
        // A re-sealed dataset has a new salt: the old key cannot open it.
        if (saved.v === 2 || saved.salt !== sealed.salt) throw new Error('stale key');
        unlocked = await openDataset(sealed, await importKey(saved.key));
      } else {
        // Sealing again makes a new data key, so an old one fails here.
        if (saved.v !== 2) throw new Error('stale key');
        const { text, people } = await openDatasetV2(sealed, await importKey(saved.key));
        const who = people.find((p) => normalizeEmail(p.email) === normalizeEmail(saved.email ?? ''));
        if (!who) throw new Error('account removed');
        unlocked = text;
        account = who;
      }
      return true;
    } catch {
      try {
        s.removeItem(KEY);
      } catch {
        /* ignore */
      }
    }
  }
  return false;
}

function remember(entry: SavedKey, persist: boolean): void {
  try {
    forgetKey();
    (persist ? localStorage : sessionStorage).setItem(KEY, JSON.stringify(entry));
  } catch {
    /* storage blocked: unlocked for this visit only */
  }
}

/**
 * False for a wrong password. Throws only when the browser cannot decrypt at all
 * (no Web Crypto, e.g. a page opened over plain http).
 */
export async function unlockWithPassword(sealed: SealedDataset, password: string, persist: boolean): Promise<boolean> {
  const key = await keyForPassword(sealed, password);
  try {
    unlocked = await openDataset(sealed, key);
  } catch {
    return false;
  }
  remember({ salt: sealed.salt, key: await exportKey(key) }, persist);
  return true;
}

/**
 * Signs in to a list sealed for accounts. False for an unknown email or a wrong
 * password; throws only when the browser cannot decrypt at all.
 */
export async function unlockWithAccount(sealed: SealedDatasetV2, email: string, password: string, persist: boolean): Promise<boolean> {
  const res = await openWithAccount(sealed, email, password);
  if (!res) return false;
  unlocked = res.text;
  account = res.account;
  remember({ v: 2, email: res.account.email, key: await exportKey(res.key) }, persist);
  return true;
}

/** Locks this device again (signs out); the password is needed on the next visit. */
export function forgetKey(): void {
  for (const s of storages()) {
    try {
      s.removeItem(KEY);
    } catch {
      /* ignore */
    }
  }
}
