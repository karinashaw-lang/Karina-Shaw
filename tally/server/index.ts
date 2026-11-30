import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { existsSync } from 'node:fs';
import { createApp } from './app';
import { createDb } from './db';
import { configFromEnv, Engine } from './engine';
import { createFeed } from './feed';
import { createPush } from './push';
import { createSms } from './sms';

const cfg = configFromEnv();
const prod = process.env.NODE_ENV === 'production';
const db = await createDb();
const feed = createFeed();
const sms = createSms();

if (prod && !cfg.demo) {
  if (feed.name === 'mock-eod' && process.env.ALLOW_MOCK_FEED !== '1') throw new Error('POLYGON_API_KEY is required in production (or ALLOW_MOCK_FEED=1)');
  if (!sms.real) throw new Error('Twilio settings are required in production (TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_FROM)');
  if (!cfg.adminPhones.size) console.warn('[tally] ADMIN_PHONES is empty — nobody can open the admin console');
}

if (feed.check) {
  try {
    await feed.check();
    console.log(`[tally] market feed ${feed.name}: OK`);
  } catch (e) {
    if (prod && !cfg.demo) throw new Error(`Market feed check failed: ${(e as Error).message}`);
    console.warn(`[tally] market feed check failed: ${(e as Error).message}`);
  }
}

const engine = new Engine(db, cfg, feed, await createPush(db), sms);
await engine.init();
const app = createApp(engine, { trustProxy: process.env.TRUST_PROXY === '1' });

if (existsSync('./dist/index.html')) {
  app.use('/*', serveStatic({ root: './dist' }));
  app.get('*', serveStatic({ path: './dist/index.html' }));
}

const tickMs = Number(process.env.TICK_MS ?? 5000);
let running = false;
const loop = async () => {
  if (running) return;
  running = true;
  try { await engine.tick(); } catch (e) { console.error('[tick]', e); } finally { running = false; }
};
await loop();
setInterval(loop, tickMs);

const port = Number(process.env.PORT ?? 8787);
serve({ fetch: app.fetch, port }, () => {
  console.log(`[tally] http://localhost:${port} · db=${db.kind} · feed=${feed.name} · sms=${sms.name}${cfg.demo ? ' · DEMO' : ''}`);
});
