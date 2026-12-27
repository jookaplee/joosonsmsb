// `npm run setup-check` (used by deploy/install.sh): does DATASET_PASSWORD open the
// starting data, and which starting data does the database hold?
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { openDb } from '../db.ts';
import { loadStartingData } from '../dataset.ts';
import { sealDataset } from '../../shared/dataset-crypto.ts';

const CLI = resolve(import.meta.dirname, '..', 'setup-check-cli.ts');
const dataset = { leads: [{ category: 'restoran_halal_western', name: 'Grill Satu', owner: 'Encik Satu', phone: '012-1111111', primaryRegion: 'Selangor' }] };

function check(env: Record<string, string>): { start: string; db: string } {
  const out = execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', CLI], {
    env: { PATH: process.env.PATH ?? '', ...env },
    encoding: 'utf8',
  });
  return JSON.parse(out.trim()) as { start: string; db: string };
}

describe('setup check', () => {
  it('tells whether the password opens the prospect list and what the database holds', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'joosons-setup-'));
    const sealed = join(dir, 'sealed.json');
    writeFileSync(sealed, JSON.stringify(await sealDataset(JSON.stringify(dataset), 'kata-laluan-betul-123', 1000)));
    const base = { DATASET_PATH: join(dir, 'none.json'), DATASET_SEALED_PATH: sealed, DB_PATH: join(dir, 'app.db') };

    assert.deepEqual(check(base), { start: 'demo', db: 'none' });
    assert.deepEqual(check({ ...base, DATASET_PASSWORD: 'salah' }), { start: 'wrong_password', db: 'none' });
    assert.deepEqual(check({ ...base, DATASET_PASSWORD: 'kata-laluan-betul-123' }), { start: 'crm', db: 'none' });

    const db = openDb(base.DB_PATH);
    assert.deepEqual(check(base), { start: 'demo', db: 'empty' });
    (await loadStartingData({ datasetPath: base.DATASET_PATH, sealedPath: sealed, log: () => {} })).load(db, '2026-12-01');
    assert.deepEqual(check({ ...base, DATASET_PASSWORD: 'kata-laluan-betul-123' }), { start: 'crm', db: 'demo' });
    (await loadStartingData({ datasetPath: base.DATASET_PATH, sealedPath: sealed, password: 'kata-laluan-betul-123' })).load(db, '2026-12-01');
    assert.deepEqual(check({ ...base, DATASET_PASSWORD: 'kata-laluan-betul-123' }), { start: 'crm', db: 'crm' });
    db.close();
  });
});
