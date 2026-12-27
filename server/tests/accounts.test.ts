// A prospect list sealed for accounts (sign-in per account): `npm run seal` with
// an accounts file, re-keying an already sealed list without changing its data,
// and the server opening it with an account's password. Test accounts only.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadStartingData } from '../dataset.ts';
import { parseCrmInput } from '../import-crm.ts';
import { crmBase } from '../../client/src/standalone/local-api.ts';
import { isSealedDatasetV2, openWithAccount, sealDataset, type SealedDatasetV2 } from '../../shared/dataset-crypto.ts';

const dataset = {
  leads: [
    { category: 'restoran_halal_western', name: 'Grill Satu', owner: 'Encik Satu', phone: '012-1111111', primaryRegion: 'Selangor' },
    { category: 'kafe_premium_steak_bbq', name: 'Kafe Dua', owner: 'Puan Dua', phone: '012-2222222', primaryRegion: 'Johor' },
  ],
};
const OWNER = { email: 'pemilik@contoh.test', password: 'Ujian-Pemilik-1234', name: 'Pemilik Ujian', phone: '0120000001', roles: ['owner', 'superuser'], locked: true };
const ADMIN = { email: 'admin@contoh.test', password: 'Ujian Admin 5678', name: 'Admin Ujian', phone: '0120000002', roles: ['superuser', 'admin'], locked: true };
const STAFF = { email: 'staf@contoh.test', password: 'Ujian-Staf-90123', name: 'Staf Ujian', roles: ['staff'], locked: false };

function seal(args: string[], env: Record<string, string>) {
  const clean = { ...process.env };
  delete clean.DATASET_PASSWORD;
  delete clean.DATASET_ACCOUNTS;
  return spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', 'server/seal-cli.ts', ...args], { env: { ...clean, ...env }, encoding: 'utf8' });
}

const read = (path: string) => JSON.parse(readFileSync(path, 'utf8')) as SealedDatasetV2;

describe('npm run seal with accounts', () => {
  const dir = mkdtempSync(join(tmpdir(), 'joosons-seal-'));
  const plain = join(dir, 'dataset.json');
  writeFileSync(plain, JSON.stringify(dataset));
  const accounts = join(dir, 'accounts.json');
  writeFileSync(accounts, JSON.stringify([OWNER, ADMIN]));
  const text = JSON.stringify(parseCrmInput(JSON.stringify(dataset)));

  it('seals a prospect list for each account, and re-keys it keeping the same data', async () => {
    const out1 = join(dir, 'sealed-1.json');
    const r1 = seal([plain, out1], { DATASET_ACCOUNTS: accounts });
    assert.equal(r1.status, 0, r1.stderr);
    assert.match(r1.stdout, /2 records/);
    assert.match(r1.stdout, /pemilik@contoh\.test - owner, superuser, fixed/);
    assert.ok(!r1.stdout.includes(OWNER.password) && !r1.stdout.includes(ADMIN.password), 'passwords are never printed');
    const sealed1 = read(out1);
    assert.ok(isSealedDatasetV2(sealed1));
    assert.ok(!readFileSync(out1, 'utf8').includes('contoh.test'), 'no email in the file');
    assert.equal((await openWithAccount(sealed1, OWNER.email, OWNER.password))?.text, text);
    assert.equal((await openWithAccount(sealed1, ADMIN.email, ADMIN.password))?.account.phone, '0120000002');

    // Sealed again for other accounts, opened with an account's password: same data, so pages keep their saved changes.
    const staff = join(dir, 'staff.json');
    writeFileSync(staff, JSON.stringify([STAFF]));
    const out2 = join(dir, 'sealed-2.json');
    const r2 = seal([out1, out2], { DATASET_ACCOUNTS: staff, DATASET_PASSWORD: ADMIN.password });
    assert.equal(r2.status, 0, r2.stderr);
    const sealed2 = read(out2);
    assert.equal(sealed2.slots.length, 1);
    const opened = await openWithAccount(sealed2, STAFF.email, STAFF.password);
    assert.equal(opened?.text, text);
    assert.equal(crmBase(opened!.text).id, crmBase(text).id);
    assert.equal(await openWithAccount(sealed2, OWNER.email, OWNER.password), null, 'accounts left out can no longer sign in');
  });

  it('re-keys a list sealed with one password (version 1) into accounts', async () => {
    const v1 = join(dir, 'v1.json');
    writeFileSync(v1, JSON.stringify(await sealDataset(text, 'abcd-efgh-jkmn-pqrs', 1000)));
    const out = join(dir, 'from-v1.json');
    const r = seal([v1, out], { DATASET_ACCOUNTS: accounts, DATASET_PASSWORD: 'ABCD EFGH JKMN PQRS' });
    assert.equal(r.status, 0, r.stderr);
    assert.equal((await openWithAccount(read(out), OWNER.email, OWNER.password))?.text, text);
  });

  it('explains what is missing instead of sealing', () => {
    const out = join(dir, 'never.json');
    const sealed1 = join(dir, 'sealed-1.json');
    assert.match(seal([sealed1, out], {}).stderr, /already sealed: give DATASET_ACCOUNTS/);
    assert.match(seal([sealed1, out], { DATASET_ACCOUNTS: accounts }).stderr, /set DATASET_PASSWORD/);
    assert.match(seal([sealed1, out], { DATASET_ACCOUNTS: accounts, DATASET_PASSWORD: 'salah-salah-salah' }).stderr, /does not open/);
    const badRoles = join(dir, 'bad-roles.json');
    writeFileSync(badRoles, JSON.stringify([{ ...OWNER, roles: ['raja'] }]));
    assert.match(seal([plain, out], { DATASET_ACCOUNTS: badRoles }).stderr, /Roles for pemilik@contoh\.test/);
  });

  it('the server opens it with any account password', async () => {
    const sealedPath = join(dir, 'sealed-1.json');
    const none = join(dir, 'none.json');
    const start = await loadStartingData({ datasetPath: none, sealedPath, password: OWNER.password, log: () => {} });
    assert.equal(start.kind, 'crm');
    assert.ok(start.ids.includes(crmBase(text).id));
    assert.equal((await loadStartingData({ datasetPath: none, sealedPath, password: ADMIN.password, log: () => {} })).kind, 'crm');
    await assert.rejects(() => loadStartingData({ datasetPath: none, sealedPath, password: 'bukan-kata-laluan', log: () => {} }), /does not open/);
    assert.equal((await loadStartingData({ datasetPath: none, sealedPath, log: () => {} })).kind, 'demo');
  });
});
