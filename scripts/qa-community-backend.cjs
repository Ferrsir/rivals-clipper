// Headless QA backend for the Community tab: the REAL community server (in-process, fake OAuth provider, real ffmpeg
// thumbnails) + the REAL desktop client and IPC handlers, behind the same JSON-lines pipe as qa-backend.cjs.
// Electron is stubbed; the "browser" that completes OAuth is simulated by fetching the server callback with a fake code.
// Usage: node scripts/qa-community-backend.cjs <rootFolder>   (requires npm run build && npm run server:build)
'use strict';
const Module = require('node:module');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const http = require('node:http');
const crypto = require('node:crypto');
const readline = require('node:readline');

const root = path.resolve(process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'sixstack-qa-community-')));
const dist = path.resolve(__dirname, '..', 'dist', 'main');
const distServer = path.resolve(__dirname, '..', 'dist-server', 'server', 'src');
const handlers = new Map();
const clock = { t: Date.now() };
let base = '';
let nextLogin = { code: 'fake:me:Meeee:m@example.com' };
const opened = [];

async function fakeBrowser(url) {
  opened.push(url);
  const state = new URL(url).searchParams.get('state');
  const q = nextLogin.cancel ? `error=access_denied&state=${state}` : `code=${encodeURIComponent(nextLogin.code)}&state=${state}`;
  const r = await fetch(`${base}/v1/auth/callback?${q}`, { redirect: 'manual' });
  const loc = r.headers.get('location');
  if (loc) fetch(loc).catch(() => undefined); // the browser lands on the app's loopback page
}

const electron = {
  app: { getPath: () => root, getVersion: () => '0.5.2-beta.1', isPackaged: false, on() {} },
  BrowserWindow: { fromWebContents: () => null, getAllWindows: () => [] },
  dialog: {}, ipcMain: { handle: (ch, fn) => handlers.set(ch, fn), removeHandler() {}, on() {} },
  safeStorage: { isEncryptionAvailable: () => false, encryptString: (s) => Buffer.from(s), decryptString: (b) => String(b) },
  shell: { openExternal: fakeBrowser, openPath: async () => '', showItemInFolder() {}, trashItem: async () => undefined },
};
const resolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) { return request === 'electron' ? 'electron-stub' : resolve.call(this, request, ...rest); };
require.cache['electron-stub'] = { id: 'electron-stub', filename: 'electron-stub', loaded: true, exports: electron };

const { Library } = require(path.join(dist, 'library.js'));
const { sidecarPath } = require(path.join(dist, 'clip-store.js'));
const { CommunityClient, startLoopback } = require(path.join(dist, 'community', 'client.js'));
const { CommunityStore } = require(path.join(dist, 'community', 'settings.js'));
const { registerCommunityIpc } = require(path.join(dist, 'community', 'ipc.js'));
const { createApp } = require(path.join(distServer, 'app.js'));
const { loadConfig } = require(path.join(distServer, 'config.js'));
const { openDb } = require(path.join(distServer, 'db.js'));
const { Storage } = require(path.join(distServer, 'storage.js'));
const { ffmpegThumbnailer } = require(path.join(distServer, 'thumb.js'));

const clipsDir = path.join(root, 'clips');
const library = new Library(() => clipsDir);
const dataDir = path.join(root, 'server');
// Invitation-only server: everyone the QA flow signs in must be on the list (strangers are not).
const ALLOWED = ['fake:me', 'fake:boss', ...['aria', 'bolt', 'cyra', 'dax', 'edda', 'fenn'].map((n) => `fake:${n}`)];
const config = loadConfig({
  COMMUNITY_SIGNING_SECRET: 'q'.repeat(40), COMMUNITY_DATA_DIR: dataDir, COMMUNITY_ADMINS: 'fake:boss', COMMUNITY_ALLOW: process.env.QA_ALLOW || ALLOWED.join(','),
  COMMUNITY_UPLOADS_PER_DAY: '200', COMMUNITY_FFMPEG: process.env.FFMPEG_PATH || 'ffmpeg',
});
const fakeProvider = {
  id: 'fake',
  authorizeUrl: ({ state }) => `https://fake.invalid/authorize?state=${state}`,
  async exchange({ code }) { const [tag, subject, name, email] = code.split(':'); if (tag !== 'fake' || !subject) throw new Error('bad code'); return { subject, name, email }; },
};
const db = openDb(path.join(dataDir, 'community.sqlite'));
const storage = new Storage(dataDir, config.signingSecret);
const app = createApp({ config, db, storage, providers: [fakeProvider], now: () => clock.t, thumbnailer: ffmpegThumbnailer(config.ffmpegPath) });
const server = http.createServer(app.handler);

let token;
const store = new CommunityStore(path.join(root, 'community.json'));
const client = new CommunityClient({
  store, tokens: { get: () => token, set: (t) => { token = t; }, clear: () => { token = undefined; } },
  openExternal: fakeBrowser, stagingDir: path.join(root, 'staging'),
  readClip: (videoFile) => ({ videoFile, sidecar: JSON.parse(fs.readFileSync(sidecarPath(videoFile), 'utf8')) }),
  makeShareCopy: async (video, dir) => { const out = path.join(dir, 'share.mp4'); fs.copyFileSync(video, out); return out; },
});

// ---------- helpers for seeding other people's data through the real HTTP API ----------
async function api(method, p, tok, body, headers = {}) {
  const res = await fetch(base + p, { method, redirect: 'manual', headers: { ...(tok ? { authorization: `Bearer ${tok}` } : {}), ...(body && !Buffer.isBuffer(body) ? { 'content-type': 'application/json' } : {}), ...headers }, body: body === undefined ? undefined : Buffer.isBuffer(body) ? body : JSON.stringify(body) });
  const text = await res.text(); let json; try { json = JSON.parse(text); } catch { /* html */ }
  return { status: res.status, json, text };
}
async function signIn(subject, name) {
  const verifier = crypto.randomBytes(32).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  const start = await api('POST', '/v1/auth/start', undefined, { provider: 'fake', challenge, clientRedirect: 'http://127.0.0.1:5555/cb' });
  const cb = await fetch(`${base}/v1/auth/callback?code=${encodeURIComponent(`fake:${subject}:${name}`)}&state=${start.json.state}`, { redirect: 'manual' });
  const ticket = new URL(cb.headers.get('location')).searchParams.get('ticket');
  const tok = (await api('POST', '/v1/auth/token', undefined, { ticket, verifier })).json;
  if (!tok.account.setupDone) await api('POST', '/v1/me/setup', tok.token, { displayName: name, ageConfirmed: true, acceptTerms: true, acceptPrivacy: true, termsVersion: 'community-terms-1' });
  return { token: tok.token, id: tok.account.id };
}
const age = (id, days) => db.prepare('UPDATE accounts SET created_at=? WHERE id=?').run(clock.t - days * 86_400_000, id);
const consent = () => ({ textVersion: 'community-publish-2', acceptedAt: clock.t, ownsContent: true, understandsNamesVisible: true });
async function publish(u, video, title, hero, finals) {
  const r = await api('POST', '/v1/clips', u.token, { clipId: 'seed-' + title, title, hero, finals, visibility: 'public', consent: consent(), sizeBytes: video.length });
  await fetch(r.json.upload.url, { method: 'PUT', headers: { 'content-type': 'video/mp4' }, body: video });
  const done = await api('POST', `/v1/clips/${r.json.clip.id}/complete`, u.token);
  clock.t += 60_000;
  return done.json.clip.id;
}
async function watchVote(u, clipId) { await api('POST', `/v1/clips/${clipId}/view`, u.token, { watchedSeconds: 8 }); return api('POST', `/v1/clips/${clipId}/vote`, u.token, {}); }

async function seed() {
  const video = fs.readFileSync(path.join(root, 'fixture.mp4'));
  const day = 86_400_000;
  const today = Math.floor(Date.now() / day) * day;
  clock.t = today - day + 12 * 3_600_000; // yesterday noon (UTC): the day whose Clip of the Day gets frozen
  const names = ['Aria', 'Bolt', 'Cyra', 'Dax', 'Edda', 'Fenn'];
  const users = [];
  for (const n of names) { const u = await signIn(n.toLowerCase(), n); age(u.id, 30); users.push(u); }
  const heroes = ['Storm', 'Hela', 'Magik', 'Luna Snow', 'Psylocke'];
  const ids = [];
  const titles = ['Four-hit clutch on Tokyo', 'Backline dive', 'Ult into team wipe', 'Last-second hold', 'One-tap streak', 'Portal flank', 'Heal-through finish', 'Zone control', 'Mirror match win', 'Triple with a twist'];
  for (let i = 0; i < 30; i++) ids.push(await publish(users[i % users.length], video, `${titles[i % titles.length]}${i >= titles.length ? ' ' + (Math.floor(i / titles.length) + 1) : ''}`, heroes[i % heroes.length], i % 6));
  // Yesterday's votes -> frozen community winner.
  for (const v of users.slice(0, 4)) await watchVote(v, ids[7]);
  for (const v of users.slice(1, 4)) await watchVote(v, ids[12]);
  // Today: engagement and the rest of the feed.
  clock.t = today + 2 * 3_600_000;
  app.sweep();
  for (const [clip, voters] of [[ids[3], users.slice(0, 5)], [ids[9], users.slice(2, 5)], [ids[14], users.slice(0, 2)], [ids[0], users.slice(1, 3)]]) for (const v of voters) await watchVote(v, clip);
  for (let i = 0; i < 12; i++) { const viewer = users[i % users.length]; for (const c of ids.slice(0, 6)) await api('POST', `/v1/clips/${c}/view`, viewer.token, { watchedSeconds: 3 }); }
  const kinds = ['hype', 'gg', 'clean'];
  for (const [i, u] of users.entries()) await api('PUT', `/v1/clips/${ids[3]}/reaction`, u.token, { kind: kinds[i % 3] });
  await api('POST', `/v1/clips/${ids[3]}/comments`, users[1].token, { body: 'That dive at the end was perfect.' }); clock.t += 4000;
  await api('POST', `/v1/clips/${ids[3]}/comments`, users[2].token, { body: 'GG! What was your ult timing?' }); clock.t += 4000;
  await api('POST', `/v1/clips/${ids[9]}/comments`, users[3].token, { body: 'Clean.' });
  return { clips: ids.length, users: names, cotdDay: new Date(today - day).toISOString().slice(0, 10), firstClip: ids[3] };
}

const shell = {
  'clips:query': (q) => library.query(q ?? {}),
  'qa:login': (mode) => { nextLogin = mode; return true; },
  'qa:allow': (list) => { config.allowList = list.length ? list : ALLOWED; return true; },
  'qa:seed': () => seed(),
  'qa:serverUrl': (url) => { store.update((s) => { s.serverUrl = url || base; }); return store.get().serverUrl; },
  'qa:base': () => base,
  'qa:opened': () => opened.slice(),
  'qa:advance': (ms) => { clock.t += ms; app.sweep(); return clock.t; },
  'qa:pages': async () => {
    const loop = await startLoopback(5000);
    const ok = await (await fetch(loop.redirectUri + '?ticket=t')).text();
    loop.close();
    const bad = await startLoopback(5000); bad.ticket.catch(() => undefined);
    const denied = await (await fetch(bad.redirectUri + '?error=not_allowed')).text();
    bad.close();
    const expired = (await api('GET', '/v1/auth/callback?state=gone&code=x')).text;
    return { ok, denied, expired, terms: (await api('GET', '/terms')).text, page: (await api('GET', '/')).text };
  },
};
registerCommunityIpc({ ipc: electron.ipcMain, client, store, enabled: () => true, beta: true, allClips: () => library.query({ limit: 100000 }).items });

const out = (msg) => process.stdout.write(JSON.stringify(msg) + '\n');
const rl = readline.createInterface({ input: process.stdin });
rl.on('close', () => { server.close(); try { db.close(); } catch { /* already closed */ } process.exit(0); });
rl.on('line', async (line) => {
  let msg; try { msg = JSON.parse(line); } catch { return; }
  try {
    const args = msg.args ?? [];
    let value;
    if (shell[msg.ch]) value = await shell[msg.ch](...args);
    else if (handlers.has(msg.ch)) value = await handlers.get(msg.ch)({ sender: { send() {} } }, ...args);
    else throw new Error(`No handler for ${msg.ch}`);
    out({ id: msg.id, ok: true, value: value === undefined ? null : value });
  } catch (err) { out({ id: msg.id, ok: false, error: String(err && err.message || err) }); }
});
server.listen(0, '127.0.0.1', () => {
  base = `http://127.0.0.1:${server.address().port}`;
  config.publicBaseUrl = base;
  store.update((s) => { s.serverUrl = base; });
  out({ ready: true, root, base });
});
