// Usage:
//   [DATASET_PASSWORD=...] npm run seal -- [dataset.json|crm.html] [out.json]
//   DATASET_ACCOUNTS=accounts.json npm run seal -- [dataset.json|crm.html|sealed.json] [out.json]
//
// Encrypts a prospect list so it can be published on the public GitHub Pages
// link: only the ciphertext (data/crm-dataset.sealed.json) is committed, and the
// page asks for a sign-in before it shows any data.
//
// - DATASET_ACCOUNTS: each account signs in with its own email and password
//   (shared/dataset-crypto.ts, version 2). The file is a JSON list of
//   { email, password, name, phone?, roles: ["owner"|"superuser"|"admin"|"staff"], locked }
//   kept OUTSIDE the repository (delete it afterwards). The sealed file holds
//   only a hash of each email, a wrapped key per account and the account
//   details encrypted under the data key - no passwords.
// - Otherwise one password opens it: DATASET_PASSWORD, or a strong random one
//   printed once (it is not stored anywhere).
//
// The input may itself be a sealed file: it is opened with DATASET_PASSWORD (for
// a list sealed for accounts, any account's password) and sealed again for
// DATASET_ACCOUNTS with exactly the same data, so pages keep the changes saved on it.
import { readFileSync, writeFileSync } from 'node:fs';
import { config } from './config.ts';
import { parseCrmInput } from './import-crm.ts';
import {
  generatePassword,
  isAnySealedDataset,
  openWithPassword,
  sealDataset,
  sealDatasetForAccounts,
  type AccountRole,
  type DatasetAccount,
} from '../shared/dataset-crypto.ts';

const SEALED_PATH = 'data/crm-dataset.sealed.json';
const ROLES = new Set<AccountRole>(['owner', 'superuser', 'admin', 'staff']);

const input = process.argv[2] ?? config.datasetPath;
const out = process.argv[3] ?? SEALED_PATH;
const source = readFileSync(input, 'utf8');
let parsed: unknown = null;
try {
  parsed = JSON.parse(source);
} catch {
  /* an HTML export */
}

const accountsFile = process.env.DATASET_ACCOUNTS;
let text: string;
if (isAnySealedDataset(parsed)) {
  if (!accountsFile) throw new Error(`${input} is already sealed: give DATASET_ACCOUNTS to seal it again for accounts`);
  if (!process.env.DATASET_PASSWORD) throw new Error(`${input} is sealed: set DATASET_PASSWORD to open it (for a list sealed for accounts, any account's password)`);
  try {
    text = await openWithPassword(parsed, process.env.DATASET_PASSWORD);
  } catch {
    throw new Error(`DATASET_PASSWORD does not open ${input}`);
  }
} else {
  text = JSON.stringify(parseCrmInput(source));
}
const records = (JSON.parse(text) as { leads: unknown[] }).leads.length;

if (accountsFile) {
  const list: unknown = JSON.parse(readFileSync(accountsFile, 'utf8'));
  if (!Array.isArray(list) || !list.length) throw new Error('DATASET_ACCOUNTS must be a JSON list of accounts');
  const accounts = list as (DatasetAccount & { password: string })[];
  for (const a of accounts) {
    if (typeof a.email !== 'string' || typeof a.password !== 'string' || typeof a.name !== 'string') throw new Error('Each account needs email, password and name');
    if (!Array.isArray(a.roles) || !a.roles.length || a.roles.some((r) => !ROLES.has(r))) throw new Error(`Roles for ${a.email}: one or more of ${[...ROLES].join(', ')}`);
  }
  const sealed = await sealDatasetForAccounts(text, accounts);
  writeFileSync(out, `${JSON.stringify(sealed)}\n`);
  console.log(`Sealed ${records} records from ${input} into ${out} for ${accounts.length} account(s):`);
  for (const a of accounts) console.log(`  ${a.email.trim().toLowerCase()} - ${a.roles.join(', ')}${a.locked ? ', fixed' : ''}`);
} else {
  const given = process.env.DATASET_PASSWORD;
  const password = given || generatePassword();
  const sealed = await sealDataset(text, password);
  writeFileSync(out, `${JSON.stringify(sealed)}\n`);
  console.log(`Sealed ${records} records from ${input} into ${out}`);
  if (!given) console.log(`Password (shown once, keep it safe): ${password}`);
}
