// The starting data of a server: the imported prospect list (plain file from
// `npm run import`, or the password-protected file kept in the repository) or,
// without one, the demo data. Also names it the way the browser-only pages do,
// so their saved changes can be moved onto the server.

import { existsSync, readFileSync } from 'node:fs';
import type { Db } from './schema.ts';
import { datasetFingerprint, importCrm, parseCrmInput } from './import-crm.ts';
import { seed } from './seed.ts';
import { isAnySealedDataset, openWithPassword } from '../shared/dataset-crypto.ts';

/** Demo data id; the same as the browser build's (client/src/standalone/local-api.ts). */
export const DEMO_BASE_ID = 'demo-2';

export interface StartingData {
  kind: 'crm' | 'demo';
  /** Where it came from, for the log. */
  from: string;
  /** Ids that name this same data in the browser-only pages (their saved changes apply to it). */
  ids: string[];
  /** Clears the database and loads the starting data as of `today`. */
  load(db: Db, today: string): unknown;
}

/** Remembers which starting data the database holds (read by `npm run setup-check`). */
function remember<T>(db: Db, kind: StartingData['kind'], summary: T): T {
  db.prepare(`INSERT INTO meta (key, value) VALUES ('start_kind', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(kind);
  return summary;
}

function crm(text: string, from: string, extraIds: string[] = []): StartingData {
  const dataset = parseCrmInput(text);
  // The pages fingerprint the dataset as JSON.stringify(parseCrmInput(file)) (see seal-cli and build-artifact).
  const normalized = JSON.stringify(dataset);
  const ids = [...new Set([normalized, text, ...extraIds].map((t) => `crm-${datasetFingerprint(t)}`))];
  return { kind: 'crm', from, ids, load: (db, today) => remember(db, 'crm', importCrm(db, dataset, { today })) };
}

export async function loadStartingData(o: { datasetPath: string; sealedPath: string; password?: string; log?: (m: string) => void }): Promise<StartingData> {
  const log = o.log ?? console.log;
  if (existsSync(o.datasetPath)) return crm(readFileSync(o.datasetPath, 'utf8'), o.datasetPath);
  if (existsSync(o.sealedPath)) {
    const sealed: unknown = JSON.parse(readFileSync(o.sealedPath, 'utf8'));
    if (!isAnySealedDataset(sealed)) throw new Error(`${o.sealedPath} is not a password-protected dataset`);
    if (!o.password) {
      log(`${o.sealedPath} needs DATASET_PASSWORD to be used; starting with demo data.`);
    } else {
      let text: string;
      try {
        // A list sealed for accounts (v2) opens with any of its accounts' passwords.
        text = await openWithPassword(sealed, o.password);
      } catch {
        throw new Error(`DATASET_PASSWORD does not open ${o.sealedPath}`);
      }
      return crm(text, o.sealedPath);
    }
  }
  return { kind: 'demo', from: 'demo data', ids: [DEMO_BASE_ID], load: (db, today) => remember(db, 'demo', seed(db, { today })) };
}
