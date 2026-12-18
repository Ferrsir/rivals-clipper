/** Entry point: `node dist-server/server/src/main.js`. Configuration is environment-only; see docs/community/deploy-aurora.md. */
import http from 'node:http';
import path from 'node:path';
import { createApp } from './app';
import { loadConfig } from './config';
import { openDb } from './db';
import { providersFromEnv } from './oauth';
import { Storage } from './storage';

const config = loadConfig();
const providers = providersFromEnv();
if (!config.allowList.length) console.warn('COMMUNITY_ALLOW is empty. All private beta sign-ins and existing sessions are disabled.');
if (!providers.length) console.warn('No OAuth provider configured (set DISCORD_CLIENT_ID/SECRET and/or GOOGLE_CLIENT_ID/SECRET). Sign-in is unavailable.');
const db = openDb(path.join(config.dataDir, 'community.sqlite'));
const app = createApp({ config, db, storage: new Storage(config.dataDir, config.signingSecret), providers });
const server = http.createServer(app.handler);
server.requestTimeout = 10 * 60_000;
server.listen(config.port, config.host, () => console.log(`SixStack community server on http://${config.host}:${config.port} (public ${config.publicBaseUrl})`));
const tick = () => { try { app.sweep(); } catch (e) { console.error('sweep failed', e); } app.backfillThumbs().catch((e) => console.error('thumbnail backfill failed', e)); };
setTimeout(tick, 5_000).unref();
const timer = setInterval(tick, 60 * 60_000);
timer.unref();
for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => { server.close(); db.close(); process.exit(0); });
