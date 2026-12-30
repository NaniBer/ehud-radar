import { createApp } from './app.js';
import { readConfig } from './config.js';
import { openDatabase, migrateDatabase } from './db/database.js';
import { createGtmClient, createGtmSignups, createGtmUsage, createNotConnectedUsage } from './modules/marketing/gtm.js';
import { createBufferStore } from './modules/marketing/bufferStore.js';
import { recordStart, startHeartbeat } from './modules/marketing/monitor.js';
import { createBufferAnalytics, createNotConnectedBuffer } from './modules/marketing/buffer.js';
import { createDemoSignups, createNotConnectedSignups } from './modules/marketing/signups.js';

try {
  const config = readConfig();
  const pool = openDatabase(config.databaseUrl);
  pool.on('error', () => console.error('The database connection was interrupted.'));
  await migrateDatabase(pool);
  await recordStart(pool);
  startHeartbeat(pool);
  // Live numbers win over the demo and off settings. Without a key, sign-ups stay "not connected" and nothing is estimated.
  const gtm = config.gtmApiKey ? createGtmClient({ apiKey: config.gtmApiKey, baseUrl: config.gtmApiUrl }) : null;
  const signups = gtm ? createGtmSignups(gtm) : config.marketingSignups === 'demo' ? createDemoSignups() : createNotConnectedSignups();
  const usage = gtm ? createGtmUsage(gtm) : createNotConnectedUsage();
  const buffer = config.bufferApiKey ? createBufferAnalytics({ apiKey: config.bufferApiKey, store: createBufferStore(pool) }) : createNotConnectedBuffer();
  const { app, store } = createApp({ ...config, pool, marketing: { signups, buffer, usage } });
  // Save a Buffer report on start and every 6 hours, so history builds up even when nobody opens the page.
  if (config.bufferApiKey) {
    const sync = () => void buffer.refresh().catch(() => console.error('Buffer sync failed.'));
    sync();
    setInterval(sync, 6 * 3600_000).unref();
  }
  const server = app.listen(config.port, config.host, () => {
    console.log(`Ehud Radar API listening at http://${config.host}:${config.port}`);
  });
  server.on('error', () => {
    console.error('Could not start the API. Check whether its port is in use.');
    store.close();
    void pool.end().finally(() => process.exit(1));
  });
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => {
      server.close(() => {
        store.close();
        void pool.end();
      });
    });
  }
} catch (error) {
  if (error instanceof Error && error.message.startsWith('Check .env')) {
    console.error(error.message);
  } else {
    console.error('Could not initialize the API.', error instanceof Error ? error.stack : error);
  }
  process.exit(1);
}
