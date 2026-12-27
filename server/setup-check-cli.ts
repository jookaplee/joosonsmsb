// `npm run setup-check`: used by deploy/install.sh before the server is (re)started.
// Prints one JSON line: whether the starting data opens with DATASET_PASSWORD
// ("crm", "demo" or "wrong_password") and what the database holds now ("none",
// "empty", "crm", "demo" or "data"). Opens the database read-only, so it is safe
// while the server runs.
import { existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { config } from './config.ts';
import { loadStartingData } from './dataset.ts';

let start: string;
try {
  start = (await loadStartingData({ datasetPath: config.datasetPath, sealedPath: config.sealedPath, password: config.datasetPassword, log: () => {} })).kind;
} catch {
  start = 'wrong_password';
}

let db = 'none';
if (existsSync(config.dbPath)) {
  try {
    const conn = new DatabaseSync(config.dbPath, { readOnly: true });
    const reps = conn.prepare('SELECT COUNT(*) AS n FROM reps').get() as { n: number };
    const kind = conn.prepare(`SELECT value FROM meta WHERE key = 'start_kind'`).get() as { value: string } | undefined;
    db = reps.n === 0 ? 'empty' : (kind?.value ?? 'data');
    conn.close();
  } catch {
    db = 'empty';
  }
}

console.log(JSON.stringify({ start, db }));
