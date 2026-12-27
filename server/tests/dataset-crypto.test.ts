// Password protection for a prospect list published on a public page.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  accountId,
  exportKey,
  generatePassword,
  importKey,
  isAnySealedDataset,
  isSealedDataset,
  isSealedDatasetV2,
  keyForPassword,
  normalizePassword,
  openDataset,
  openDatasetV2,
  openWithAccount,
  openWithPassword,
  sealDataset,
  sealDatasetForAccounts,
} from '../../shared/dataset-crypto.ts';

const TEXT = JSON.stringify({ leads: [{ name: 'Contoh Grill', phone: '012-3456789' }] });
const ITER = 1000; // fast for tests; real data uses the default

describe('dataset encryption', () => {
  it('opens with the right password and keeps no plaintext', async () => {
    const sealed = await sealDataset(TEXT, 'abcd-efgh-jkmn-pqrs', ITER);
    assert.ok(isSealedDataset(sealed));
    assert.equal(sealed.iter, ITER);
    assert.ok(!JSON.stringify(sealed).includes('Contoh'));
    assert.equal(await openDataset(sealed, await keyForPassword(sealed, 'abcd-efgh-jkmn-pqrs')), TEXT);
  });

  it('ignores case, spaces and dashes in the password', async () => {
    const sealed = await sealDataset(TEXT, 'abcd-efgh-jkmn-pqrs', ITER);
    assert.equal(normalizePassword(' ABCD efgh-JKMN pqrs '), 'abcdefghjkmnpqrs');
    assert.equal(await openDataset(sealed, await keyForPassword(sealed, 'ABCD EFGH JKMN PQRS')), TEXT);
  });

  it('rejects a wrong password and tampered data', async () => {
    const sealed = await sealDataset(TEXT, 'abcd-efgh-jkmn-pqrs', ITER);
    await assert.rejects(async () => openDataset(sealed, await keyForPassword(sealed, 'abcd-efgh-jkmn-pqrt')));
    const ct = Buffer.from(sealed.ct, 'base64');
    ct[0] ^= 1;
    const tampered = { ...sealed, ct: ct.toString('base64') };
    await assert.rejects(async () => openDataset(tampered, await keyForPassword(sealed, 'abcd-efgh-jkmn-pqrs')));
  });

  it('a remembered key opens the data without the password', async () => {
    const sealed = await sealDataset(TEXT, 'abcd-efgh-jkmn-pqrs', ITER);
    const saved = await exportKey(await keyForPassword(sealed, 'abcd-efgh-jkmn-pqrs'));
    assert.equal(await openDataset(sealed, await importKey(saved)), TEXT);
  });

  it('every seal uses a fresh salt and IV', async () => {
    const a = await sealDataset(TEXT, 'abcd-efgh-jkmn-pqrs', ITER);
    const b = await sealDataset(TEXT, 'abcd-efgh-jkmn-pqrs', ITER);
    assert.notEqual(a.salt, b.salt);
    assert.notEqual(a.iv, b.iv);
    assert.notEqual(a.ct, b.ct);
  });

  it('refuses short passwords and generates strong ones', async () => {
    await assert.rejects(() => sealDataset(TEXT, 'short', ITER), /password_too_short/);
    const p = generatePassword();
    assert.match(p, /^[a-z2-9]{4}(-[a-z2-9]{4}){3}$/);
    assert.ok(!/[01ilo]/.test(p));
    assert.notEqual(generatePassword(), p);
  });
});

describe('dataset sealed for accounts (sign-in per account)', () => {
  // Test accounts only; real accounts are sealed with `npm run seal` from a file outside the repository.
  const OWNER = { email: 'Pemilik@Contoh.test', password: 'Ujian-Pemilik-1234', name: 'Pemilik Ujian', phone: '0120000001', roles: ['owner', 'superuser'] as const, locked: true };
  const ADMIN = { email: 'admin@contoh.test', password: 'Ujian Admin 5678', name: 'Admin Ujian', phone: '0120000002', roles: ['superuser', 'admin'] as const, locked: true };
  const seal = () => sealDatasetForAccounts(TEXT, [{ ...OWNER, roles: [...OWNER.roles] }, { ...ADMIN, roles: [...ADMIN.roles] }], ITER);

  it('each account opens it with its own email and password', async () => {
    const sealed = await seal();
    assert.ok(isSealedDatasetV2(sealed) && isAnySealedDataset(sealed) && !isSealedDataset(sealed));
    assert.equal(sealed.slots.length, 2);
    const owner = await openWithAccount(sealed, '  PEMILIK@contoh.test ', 'Ujian-Pemilik-1234');
    assert.equal(owner?.text, TEXT);
    assert.deepEqual(owner?.account, { email: 'pemilik@contoh.test', name: 'Pemilik Ujian', phone: '0120000001', roles: ['owner', 'superuser'], locked: true });
    const admin = await openWithAccount(sealed, 'admin@contoh.test', ' Ujian Admin 5678 ');
    assert.equal(admin?.text, TEXT);
    assert.deepEqual(admin?.account.roles, ['superuser', 'admin']);
    // A device remembers the data key, not the password.
    const again = await openDatasetV2(sealed, await importKey(await exportKey(admin!.key)));
    assert.equal(again.text, TEXT);
    assert.equal(again.people.length, 2);
  });

  it('refuses wrong passwords, other accounts\' passwords and unknown emails', async () => {
    const sealed = await seal();
    assert.equal(await openWithAccount(sealed, OWNER.email, 'ujian-pemilik-1234'), null, 'passwords are case-sensitive');
    assert.equal(await openWithAccount(sealed, OWNER.email, ADMIN.password), null);
    assert.equal(await openWithAccount(sealed, 'orang@lain.test', OWNER.password), null);
  });

  it('the public file shows no email, phone, name, password or data', async () => {
    const json = JSON.stringify(await seal());
    for (const secret of ['contoh.test', 'Pemilik', 'Admin Ujian', '0120000001', 'Ujian-Pemilik-1234', 'Ujian Admin', 'Contoh Grill', '012-3456789']) {
      assert.ok(!json.toLowerCase().includes(secret.toLowerCase()), `${secret} must not appear`);
    }
  });

  it('opens with any account password alone (server DATASET_PASSWORD), and v1 still works', async () => {
    const sealed = await seal();
    assert.equal(await openWithPassword(sealed, ADMIN.password), TEXT);
    assert.equal(await openWithPassword(sealed, OWNER.password), TEXT);
    await assert.rejects(() => openWithPassword(sealed, 'bukan-kata-laluan-ini'));
    const v1 = await sealDataset(TEXT, 'abcd-efgh-jkmn-pqrs', ITER);
    assert.equal(await openWithPassword(v1, 'ABCD EFGH JKMN PQRS'), TEXT);
  });

  it('refuses short passwords, repeated or malformed emails, and no accounts', async () => {
    const one = (o: { email?: string; password?: string }) => sealDatasetForAccounts(TEXT, [{ ...OWNER, roles: [...OWNER.roles], ...o }], ITER);
    await assert.rejects(() => one({ password: 'pendek-123' }), /password_too_short/);
    await assert.rejects(() => one({ email: 'bukan-emel' }), /bad_email/);
    await assert.rejects(() => sealDatasetForAccounts(TEXT, [], ITER), /no_accounts/);
    await assert.rejects(
      () => sealDatasetForAccounts(TEXT, [{ ...OWNER, roles: [...OWNER.roles] }, { ...ADMIN, roles: [...ADMIN.roles], email: 'PEMILIK@contoh.test' }], ITER),
      /duplicate_email/,
    );
    assert.equal(await accountId('A@B.test'), await accountId(' a@b.test '));
  });
});
