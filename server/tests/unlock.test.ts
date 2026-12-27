// The page's sign-in (client/src/standalone/unlock.ts), with the browser's
// storage and the embedded <script id="crm-dataset-sealed"> simulated.
import { before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { sealDataset, sealDatasetForAccounts, type AnySealedDataset, type SealedDataset, type SealedDatasetV2 } from '../../shared/dataset-crypto.ts';

class MemoryStorage {
  private m = new Map<string, string>();
  getItem(k: string) {
    return this.m.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.m.set(k, String(v));
  }
  removeItem(k: string) {
    this.m.delete(k);
  }
  dump() {
    return [...this.m.values()].join('\n');
  }
}

const local = new MemoryStorage();
const session = new MemoryStorage();
let embedded = '';
Object.assign(globalThis, {
  localStorage: local,
  sessionStorage: session,
  document: { getElementById: (id: string) => (id === 'crm-dataset-sealed' ? { textContent: embedded } : null) },
});
type Unlock = typeof import('../../client/src/standalone/unlock.ts');
let unlock: Unlock;

const TEXT = JSON.stringify({ leads: [{ name: 'Contoh Grill', phone: '012-3456789' }] });
const ITER = 1000;
const OWNER = { email: 'pemilik@contoh.test', password: 'Ujian-Pemilik-1234', name: 'Pemilik Ujian', phone: '0120000001', roles: ['owner', 'superuser'] as ('owner' | 'superuser')[], locked: true };
const ADMIN = { email: 'admin@contoh.test', password: 'Ujian Admin 5678', name: 'Admin Ujian', roles: ['superuser', 'admin'] as ('superuser' | 'admin')[], locked: true };

const forAccounts = () => sealDatasetForAccounts(TEXT, [OWNER, ADMIN], ITER);
const embed = (s: AnySealedDataset) => {
  embedded = JSON.stringify(s);
  return unlock.sealedDataset();
};

before(async () => {
  unlock = await import('../../client/src/standalone/unlock.ts');
});

describe('signing in on the page', () => {
  it('signs in with an account, remembers only the key, and signs out', async () => {
    const sealed = embed(await forAccounts()) as SealedDatasetV2;
    assert.equal(sealed.v, 2);
    assert.equal(await unlock.unlockWithAccount(sealed, OWNER.email, 'Salah-Kata-Laluan', true), false);
    assert.equal(unlock.unlockedDataset(), null);
    assert.equal(await unlock.unlockWithAccount(sealed, ' PEMILIK@contoh.test', OWNER.password, true), true);
    assert.equal(unlock.unlockedDataset(), TEXT);
    assert.deepEqual(unlock.currentAccount()?.roles, ['owner', 'superuser']);
    assert.equal(unlock.currentAccount()?.locked, true);
    assert.ok(local.dump().includes('"v":2') && !local.dump().includes(OWNER.password), 'the key is kept, never the password');

    // The phone number works as the sign-in name too.
    assert.equal(await unlock.unlockWithAccount(sealed, '+60 12-000 0001', OWNER.password, true), true);
    assert.equal(unlock.currentAccount()?.email, 'pemilik@contoh.test');
    assert.equal(await unlock.unlockWithAccount(sealed, '012-000 0001', ADMIN.password, true), false, "the owner's phone with the admin's password");

    // Next visit: the remembered key opens it without signing in.
    assert.equal(await unlock.unlockWithSavedKey(sealed), true);
    assert.equal(unlock.currentAccount()?.email, 'pemilik@contoh.test');

    // Sealed again (new data key): the old key no longer fits and is dropped.
    const resealed = embed(await forAccounts())!;
    assert.equal(await unlock.unlockWithSavedKey(resealed), false);
    assert.equal(local.dump(), '');

    // "Ingat pada peranti ini" off: kept for this visit only; signing out forgets it.
    assert.equal(await unlock.unlockWithAccount(resealed as SealedDatasetV2, ADMIN.email, ADMIN.password, false), true);
    assert.equal(local.dump(), '');
    assert.ok(session.dump().includes('admin@contoh.test'));
    unlock.forgetKey();
    assert.equal(await unlock.unlockWithSavedKey(resealed), false);
  });

  it('a page with one password still opens with it, and its key does not open an account list', async () => {
    const v1 = embed(await sealDataset(TEXT, 'abcd-efgh-jkmn-pqrs', ITER)) as SealedDataset;
    assert.equal(v1.v, 1);
    assert.equal(await unlock.unlockWithPassword(v1, 'ABCD EFGH JKMN PQRS', true), true);
    assert.equal(await unlock.unlockWithSavedKey(v1), true);
    const v2 = embed(await forAccounts())!;
    assert.equal(await unlock.unlockWithSavedKey(v2), false);
    embedded = '{"v":3}';
    assert.equal(unlock.sealedDataset(), null);
  });
});
