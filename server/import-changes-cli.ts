// Usage: npm run import-changes -- <export.json> [--force]
// Moves the work saved in a browser-only page (GitHub Pages / claude.ai, via
// "Export saved changes") onto this server's database. The server's data is
// replaced by the page's: the same starting data, then the page's changes.
import { readFileSync } from 'node:fs';
import { config } from './config.ts';
import { openDb } from './db.ts';
import { loadStartingData } from './dataset.ts';
import { importChanges } from './replay.ts';

const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith('--'));
if (!file) {
  console.error('Usage: npm run import-changes -- <export.json> [--force]');
  process.exit(1);
}
const start = await loadStartingData({ datasetPath: config.datasetPath, sealedPath: config.sealedPath, password: config.datasetPassword });
const db = openDb(config.dbPath);
try {
  const result = importChanges(db, JSON.parse(readFileSync(file, 'utf8')), { start, force: args.includes('--force') });
  console.log(`Imported ${file} into ${config.dbPath} (starting data: ${start.from})`);
  console.table({ applied: result.applied, failed: result.failed, photos: result.images });
  for (const e of result.errors) console.log(`  ! ${e}`);
} catch (e) {
  console.error((e as Error).message);
  process.exitCode = 1;
} finally {
  db.close();
}
