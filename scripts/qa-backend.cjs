// Headless QA backend: the production main-process modules behind a JSON-lines pipe.
// Electron is replaced by a tiny stub so the real Library, sidecar writers and Studio
// handlers (src/main/studio/register.ts) run on synthetic fixtures in a temp folder.
// Usage: node scripts/qa-backend.cjs <rootFolder>   (requires npm run build)
// stdin: {"id":1,"ch":"clips:query","args":[{...}]}   stdout: {"id":1,"ok":true,"value":...}
'use strict';
const Module = require('node:module');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const readline = require('node:readline');

const root = path.resolve(process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'sixstack-qa-')));
const dist = path.resolve(__dirname, '..', 'dist', 'main');
const handlers = new Map();
const external = [];
const electron = {
  app: { getPath: () => root, getVersion: () => '0.5.1', isPackaged: false, on() {} },
  BrowserWindow: { fromWebContents: () => null, getAllWindows: () => [] },
  dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }), showSaveDialog: async () => ({ canceled: true }), showMessageBox: async () => ({ response: 1 }) },
  ipcMain: { handle: (ch, fn) => handlers.set(ch, fn), removeHandler: (ch) => handlers.delete(ch), on() {} },
  safeStorage: { isEncryptionAvailable: () => false, encryptString: (s) => Buffer.from(s), decryptString: (b) => String(b) },
  shell: { openExternal: async (u) => { external.push(u); }, openPath: async () => '', showItemInFolder: () => {}, trashItem: async (f) => fs.rmSync(f, { force: true }) },
};
const resolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) {
  return request === 'electron' ? 'electron-stub' : resolve.call(this, request, ...rest);
};
require.cache['electron-stub'] = { id: 'electron-stub', filename: 'electron-stub', loaded: true, exports: electron };

const { Library } = require(path.join(dist, 'library.js'));
const { setClipDetails, setClipFavorite } = require(path.join(dist, 'clip-details.js'));
const { setLocalMatchReference } = require(path.join(dist, 'local-match.js'));
const { updateSidecar, sidecarPath } = require(path.join(dist, 'clip-store.js'));
const { registerStudio } = require(path.join(dist, 'studio', 'register.js'));

const clipsDir = path.join(root, 'clips');
const settings = { rootFolder: root, useMicInReelsByDefault: false };
const library = new Library(() => clipsDir);
registerStudio({ getSettings: () => settings, ffmpegPath: () => process.env.FFMPEG_PATH || 'ffmpeg', ai: undefined });

// Exercise the real local pass on the synthetic clips. AI and name reading stay off.
require(path.join(dist, 'impact', 'register.js')).registerImpact({
  ipc: electron.ipcMain, clipsFolder: () => clipsDir,
  ffmpeg: async () => process.env.FFMPEG_PATH || 'ffmpeg',
  canRun: () => true, settings: () => ({ playerName: '', readScreenText: false, hudScale: 1, hudAspect: 0 }),
  progress() {}, confirmAi: async () => undefined,
});

const inClips = (f) => path.resolve(String(f)).startsWith(clipsDir + path.sep);
const shell = {
  'clips:query': (q) => library.query(q ?? {}),
  'clips:facets': () => library.facets(),
  'clip:setDetails': (f, t, d) => setClipDetails(f, clipsDir, t, d),
  'clip:setFavorite': (f, v) => setClipFavorite(f, clipsDir, v),
  'clip:setLocalMatch': (f, r) => setLocalMatchReference(f, clipsDir, r),
  'clip:rate': (f, r) => { if (!inClips(f)) throw new Error('not a clip'); return updateSidecar(f, { rating: Math.round(Number(r)) }); },
  'clip:setMic': (f, v) => { if (!inClips(f)) throw new Error('not a clip'); return updateSidecar(f, { useMic: !!v }); },
  'clip:delete': (f) => { if (!inClips(f)) throw new Error('not a clip'); fs.rmSync(sidecarPath(f), { force: true }); return true; },
  'qa:external': () => external.slice(),
};

const out = (msg) => process.stdout.write(JSON.stringify(msg) + '\n');
readline.createInterface({ input: process.stdin }).on('line', async (line) => {
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  try {
    const args = msg.args ?? [];
    let value;
    if (shell[msg.ch]) value = await shell[msg.ch](...args);
    else if (handlers.has(msg.ch)) value = await handlers.get(msg.ch)({ sender: { send() {} } }, ...args);
    else throw new Error(`No handler for ${msg.ch}`);
    out({ id: msg.id, ok: true, value: value === undefined ? null : value });
  } catch (err) {
    out({ id: msg.id, ok: false, error: String(err && err.message || err) });
  }
});
out({ ready: true, root });
