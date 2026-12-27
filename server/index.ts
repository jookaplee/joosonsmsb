import { resolve } from 'node:path';
import Anthropic from '@anthropic-ai/sdk';
import { config } from './config.ts';
import { isEmpty, openDb } from './db.ts';
import { todayLocal } from '../shared/dates.ts';
import { createApp, normalizeBase, type CardReader } from './app.ts';
import { createServerAgent } from './agent-runner.ts';
import { createWaLive } from './wa-live.ts';
import { loadStartingData } from './dataset.ts';
import { importChanges } from './replay.ts';
import { readCard } from '../shared/card-reader.ts';

// A public server with customer data must not be open to everyone.
if (process.env.NODE_ENV === 'production' && !config.auth && process.env.ALLOW_NO_LOGIN !== 'true') {
  console.error('Set DASHBOARD_PASSWORD (and DASHBOARD_USER) before running in production: the dashboard holds customer data.');
  process.exit(1);
}

const today = () => config.today ?? todayLocal();
const db = openDb(config.dbPath);

/** Starting data: the imported prospect list (plain, or password-protected with DATASET_PASSWORD), else demo data. */
let start;
try {
  start = await loadStartingData({ datasetPath: config.datasetPath, sealedPath: config.sealedPath, password: config.datasetPassword });
} catch (e) {
  console.error((e as Error).message);
  process.exit(1);
}
const resetBase = () => start.load(db, today());

if (isEmpty(db)) {
  const summary = resetBase();
  console.log(`Database was empty - loaded starting data from ${start.from}:`, summary);
}

const agentRunner = config.agent ? createServerAgent({ db, today }) : undefined;
const waLive = createWaLive({ db, today, config: { ...config.whatsapp, agent: config.agent } });
if (waLive.live) console.log('WhatsApp Business API connected: webhook at /webhooks/whatsapp');

// Business cards are read here when the server has an Anthropic key (else in each browser).
const cardClient = config.cardReader ? new Anthropic() : null;
const cardReader: CardReader | undefined = cardClient ? { read: (input) => readCard({ client: cardClient, ...input }) } : undefined;

const app = createApp({
  db,
  today,
  basePath: config.basePath,
  cardReader,
  cardFlags: { server: !!cardReader },
  changeImport: (file, o) => importChanges(db, file, { start, force: o.force }),
  appName: config.appName,
  allowReset: config.allowReset,
  resetBase,
  agentRunner,
  waLive,
  auth: config.auth,
  waFlags: { live: waLive.live, agentServer: waLive.agentServer },
  staticDir: process.env.NODE_ENV === 'production' ? resolve(config.root, 'dist') : undefined,
});

const server = app.listen(config.port, () => {
  console.log(`Dashboard on http://localhost:${config.port}${normalizeBase(config.basePath)}${config.auth ? ' (sign-in required)' : ''}`);
  agentRunner?.startAutopilot();
});

const shutdown = () => {
  agentRunner?.stop();
  waLive.stop();
  server.close(() => {
    db.close();
    process.exit(0);
  });
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
