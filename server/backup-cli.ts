// Usage: npm run backup [-- <file.db>]
// A consistent copy of the database (with card photos) while the server keeps
// running, by default /data/backups/joosons-YYYY-MM-DD-HHMM.db next to the database.
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { config } from './config.ts';

const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '').replace(/^(\d{8})(\d{4})$/, '$1-$2');
const out = process.argv[2] ?? join(dirname(config.dbPath), 'backups', `joosons-${stamp}.db`);
mkdirSync(dirname(out), { recursive: true });
const db = new DatabaseSync(config.dbPath, { readOnly: true });
db.prepare('VACUUM INTO ?').run(out);
db.close();
console.log(`Backup written to ${out}`);
