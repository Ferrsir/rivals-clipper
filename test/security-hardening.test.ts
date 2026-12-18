// Regression tests for the December 2026 beta code review (docs/release/beta-code-review-2026-12.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { redact } from '../src/main/beta';
import { download, TOOL_SHA256 } from '../src/main/studio/tools';
import { allowPermission, isAppPage, isExternalLink } from '../src/main/window-guard';

const repo = path.join(__dirname, '..', '..');

test('the app window only ever shows its own page', () => {
  const index = path.join(os.tmpdir(), 'app', 'renderer', 'index.html');
  const own = pathToFileURL(index).href;
  assert.equal(isAppPage(own, index), true);
  assert.equal(isAppPage(own + '#library', index), true);
  assert.equal(isAppPage(pathToFileURL(path.join(os.tmpdir(), 'Downloads', 'evil.html')).href, index), false, 'a dropped file does not load in the privileged window');
  assert.equal(isAppPage(pathToFileURL(path.join(os.tmpdir(), 'clip.mp4')).href, index), false);
  assert.equal(isAppPage('https://example.com/', index), false);
  assert.equal(isAppPage('not a url', index), false);
  assert.equal(isExternalLink('https://example.com/x'), true);
  for (const url of ['http://example.com', 'file:///C:/Windows/system32/calc.exe', 'javascript:alert(1)', 'ms-settings:', '']) assert.equal(isExternalLink(url), false, url);
  assert.equal(allowPermission('clipboard-sanitized-write'), true);
  assert.equal(allowPermission('fullscreen'), true);
  for (const p of ['media', 'geolocation', 'notifications', 'openExternal', 'clipboard-read', 'hid', 'serial']) assert.equal(allowPermission(p), false, p);
});

test('main window wiring keeps navigation, popups and permissions locked down', () => {
  const main = fs.readFileSync(path.join(repo, 'src/main/main.ts'), 'utf8');
  for (const needle of ["'will-navigate'", 'setWindowOpenHandler', 'setPermissionRequestHandler', 'sandbox: true', 'contextIsolation: true', 'nodeIntegration: false']) assert.ok(main.includes(needle), needle);
});

test('the renderer has no generic AI channel that could send arbitrary files past the tagging consent', () => {
  const preload = fs.readFileSync(path.join(repo, 'src/preload/preload.ts'), 'utf8');
  const main = fs.readFileSync(path.join(repo, 'src/main/main.ts'), 'utf8');
  assert.ok(!preload.includes("'ai:ask'"));
  assert.ok(!/ipcMain\.handle\('ai:ask'/.test(main));
});

test('crash log redaction covers forward-slash Windows profiles and email addresses', () => {
  const out = redact('at file:///C:/Users/Alice/AppData/Local/Programs/sixstack/renderer.js:1 C:\\Users\\Bob\\x signed in as alice.smith+rc@example.co.uk', 'C:\\Users\\Carol');
  assert.ok(!out.includes('Alice'), out);
  assert.ok(!out.includes('Bob'), out);
  assert.ok(!out.includes('alice.smith'), out);
  assert.match(out, /\[EMAIL\]/);
});

test('downloaded speech tools must match their pinned checksum before they are kept', async () => {
  assert.equal(Object.keys(TOOL_SHA256).length, 2);
  for (const v of Object.values(TOOL_SHA256)) assert.match(v, /^[0-9a-f]{64}$/);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tools-'));
  try {
    const body = Buffer.from('a real program zip');
    const good = createHash('sha256').update(body).digest('hex');
    const fake = (async () => new Response(body)) as unknown as typeof fetch;
    const bad = path.join(dir, 'bad.zip');
    await assert.rejects(download('https://x/bad.zip', bad, undefined, 'the tool', undefined, '0'.repeat(64), fake), /expected checksum/);
    assert.equal(fs.existsSync(bad), false, 'a mismatching download is removed');
    assert.deepEqual(fs.readdirSync(dir), [], 'no partial file left');
    const ok = path.join(dir, 'ok.zip');
    await download('https://x/ok.zip', ok, undefined, 'the tool', undefined, good, fake);
    assert.deepEqual(fs.readFileSync(ok), body);
    // A stale or tampered file already on disk is not trusted just because it exists.
    fs.writeFileSync(ok, 'tampered');
    await download('https://x/ok.zip', ok, undefined, 'the tool', undefined, good, fake);
    assert.deepEqual(fs.readFileSync(ok), body);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
