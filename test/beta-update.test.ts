// Private-beta in-app updates: the server publishes an installer behind the community session, the client checks a
// manifest, downloads, verifies the SHA-256 and installs only after being asked. Stable builds keep their own updater.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BETA_INSTALLER_NAME, betaInstallerName, compareBetaVersions, parseBetaManifest } from '../src/shared/beta-update';
import { BetaUpdater, type BetaUpdateState } from '../src/main/beta-updater';
import { installerCommand, INSTALLER_NAME } from '../src/main/updater';
import { BetaUpdateStore } from '../server/src/beta-updates';
import { publishBetaCli } from '../server/src/publish-beta';
import { harness, type Harness } from './helpers/community-server';

const tmp = (p: string) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const sha = (b: Buffer) => crypto.createHash('sha256').update(b).digest('hex');
/** A fake installer: a Windows-looking header and 1.5 MB of filler, unique per seed. */
const installer = (seed: string) => Buffer.concat([Buffer.from('MZ'), crypto.createHash('sha256').update(seed).digest(), Buffer.alloc(1_500_000, seed.charCodeAt(0))]);
function localInstaller(seed: string, name = 'SixStack-Beta-Setup-0.5.2-beta.6.exe') {
  const file = path.join(tmp('beta-src-'), name);
  const bytes = installer(seed);
  fs.writeFileSync(file, bytes);
  return { file, bytes };
}

test('beta versions compare as a person expects', () => {
  assert.ok(compareBetaVersions('0.5.2-beta.10', '0.5.2-beta.9') > 0);
  assert.ok(compareBetaVersions('0.5.2-beta.6', '0.5.2-beta.6') === 0);
  assert.ok(compareBetaVersions('0.5.2-beta.5', '0.5.2-beta.6') < 0);
  assert.ok(compareBetaVersions('0.5.3-beta.1', '0.5.2-beta.99') > 0);
  assert.ok(compareBetaVersions('0.5.2', '0.5.2-beta.9') > 0, 'a release beats its own betas');
  assert.ok(compareBetaVersions('0.5.2-beta.1', '0.5.1') > 0);
});

test('manifests are validated and installer names cannot carry a path', () => {
  const ok = { version: '0.5.2-beta.6', sha256: 'a'.repeat(64), size: 5, notes: 'hi', publishedAt: 1 };
  assert.deepEqual(parseBetaManifest(ok), ok);
  for (const bad of [{ ...ok, version: '../../x' }, { ...ok, version: '0.5.2-beta.6/../x' }, { ...ok, sha256: 'A'.repeat(64) }, { ...ok, sha256: 'a'.repeat(63) }, { ...ok, size: 0 }, { ...ok, size: 2 ** 40 }, null, [], 'x'])
    assert.equal(parseBetaManifest(bad), undefined);
  assert.ok(BETA_INSTALLER_NAME.test(betaInstallerName('0.5.2-beta.6')));
  assert.ok(!BETA_INSTALLER_NAME.test('SixStack-Beta-Setup-..\\evil.exe'));
  assert.ok(!INSTALLER_NAME.test(betaInstallerName('0.5.2-beta.6')), 'the stable updater never accepts a beta installer');
  assert.throws(() => installerCommand(1, 'C:\\t\\SixStack-Beta-Setup-0.5.2-beta.6.exe', 'a'.repeat(64), 5), /Invalid installer receipt/);
  assert.match(installerCommand(1, 'C:\\t\\SixStack-Beta-Setup-0.5.2-beta.6.exe', 'a'.repeat(64), 5, BETA_INSTALLER_NAME), /Start-Process/);
});

// ---------- server ----------

let h: Harness;
const withServer = async (fn: () => Promise<void>) => { h = await harness(); try { await fn(); } finally { await h.close(); } };
const store = () => new BetaUpdateStore(h.dir, () => h.clock.t);

test('server: nothing is served without a community session, and nothing is published by default', () => withServer(async () => {
  assert.equal((await h.call('GET', '/v1/beta/manifest')).status, 401);
  assert.equal((await h.call('GET', `/v1/beta/installer?sha256=${'a'.repeat(64)}`)).status, 401);
  const me = await h.signIn('me');
  const m = await h.call('GET', '/v1/beta/manifest', { token: me.token });
  assert.equal(m.status, 200);
  assert.deepEqual(m.json, { manifest: null });
  assert.equal((await h.call('GET', `/v1/beta/installer?sha256=${'a'.repeat(64)}`, { token: me.token })).status, 404);
}));

test('server: a published installer is served to signed-in testers with the hash the owner can check', () => withServer(async () => {
  const { file, bytes } = localInstaller('one');
  const published = await store().publishFile(file, { version: '0.5.2-beta.6', notes: 'Fixes slow-mo sound' });
  assert.equal(published.sha256, sha(bytes));
  assert.equal(published.size, bytes.length);
  const me = await h.signIn('me');
  const m = await h.call('GET', '/v1/beta/manifest', { token: me.token });
  assert.deepEqual(m.json.manifest, { version: '0.5.2-beta.6', sha256: sha(bytes), size: bytes.length, notes: 'Fixes slow-mo sound', publishedAt: h.clock.t });
  const res = await fetch(`${h.base}/v1/beta/installer?sha256=${sha(bytes)}`, { headers: { authorization: `Bearer ${me.token}` } });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-disposition'), 'attachment; filename="SixStack-Beta-Setup-0.5.2-beta.6.exe"');
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.equal(sha(Buffer.from(await res.arrayBuffer())), sha(bytes));
  // Anything but the current hash is refused, so a tester never gets bytes they were not told about.
  assert.equal((await h.call('GET', `/v1/beta/installer?sha256=${'b'.repeat(64)}`, { token: me.token })).status, 409);
  assert.equal((await h.call('GET', '/v1/beta/installer', { token: me.token })).status, 409);
  assert.equal((await h.call('GET', `/v1/beta/installer?sha256=${sha(bytes)}`, { token: 'not-a-session' })).status, 401);
}));

test('server: someone who is not on the allow-list cannot download', () => withServer(async () => {
  const { file, bytes } = localInstaller('allow');
  await store().publishFile(file, { version: '0.5.2-beta.6' });
  const me = await h.signIn('me');
  h.config.allowList.length = 0; // removed from the allow-list: existing sessions stop working too
  assert.equal((await h.call('GET', '/v1/beta/manifest', { token: me.token })).status, 401);
  assert.equal((await h.call('GET', `/v1/beta/installer?sha256=${sha(bytes)}`, { token: me.token })).status, 401);
}));

test('server: publishing validates the file and keeps only the newest installer', () => withServer(async () => {
  const s = store();
  const a = localInstaller('a'), b = localInstaller('b', 'x.exe');
  await s.publishFile(a.file, { version: '0.5.2-beta.6' });
  await assert.rejects(s.publishFile(b.file, { version: '0.5.2-beta.6' }), /not newer/);
  await assert.rejects(s.publishFile(b.file, { version: '0.5.2-beta.5' }), /not newer/);
  await assert.rejects(s.publishFile(b.file, { version: '../evil' }), /not a version/);
  const text = path.join(tmp('beta-txt-'), 'notes.exe'); fs.writeFileSync(text, Buffer.alloc(2_000_000, 65));
  await assert.rejects(s.publishFile(text, { version: '0.5.2-beta.7' }), /not a Windows executable/);
  const tiny = path.join(tmp('beta-tiny-'), 't.exe'); fs.writeFileSync(tiny, 'MZ');
  await assert.rejects(s.publishFile(tiny, { version: '0.5.2-beta.7' }), /too small/);
  assert.equal(s.current()!.sha256, sha(a.bytes), 'a rejected publish changes nothing');
  await s.publishFile(b.file, { version: '0.5.2-beta.7', notes: 'n' });
  assert.deepEqual(fs.readdirSync(s.dir).filter((f) => f.startsWith('installer-')), [`installer-${sha(b.bytes)}.exe`]);
  // Rolling back is possible, but only on purpose.
  await s.publishFile(a.file, { version: '0.5.2-beta.5', allowOlder: true });
  assert.equal(s.current()!.version, '0.5.2-beta.5');
  s.unpublish();
  assert.equal(s.current(), undefined);
}));

test('server: a manifest whose installer went missing or changed size is not offered', () => withServer(async () => {
  const { file } = localInstaller('gone');
  const m = await store().publishFile(file, { version: '0.5.2-beta.6' });
  const me = await h.signIn('me');
  fs.appendFileSync(store().installerFile(m.sha256), 'x');
  assert.deepEqual((await h.call('GET', '/v1/beta/manifest', { token: me.token })).json, { manifest: null });
}));

test('publish CLI: publishes from a local file, reads the version from the name, and needs the data dir', async () => {
  const dir = tmp('beta-cli-');
  const { file, bytes } = localInstaller('cli');
  const lines: string[] = [];
  const out = { log: (l: string) => lines.push(l) };
  await assert.rejects(publishBetaCli(['--installer', file], {}, out), /COMMUNITY_DATA_DIR/);
  assert.equal(await publishBetaCli(['--installer', file, '--notes', 'hello'], { COMMUNITY_DATA_DIR: dir }, out), 0);
  const m = new BetaUpdateStore(dir).current()!;
  assert.deepEqual([m.version, m.sha256, m.notes], ['0.5.2-beta.6', sha(bytes), 'hello']);
  assert.match(lines.join('\n'), new RegExp(sha(bytes)));
  assert.equal(await publishBetaCli(['--status'], { COMMUNITY_DATA_DIR: dir }, out), 0);
  assert.equal(await publishBetaCli(['--unpublish'], { COMMUNITY_DATA_DIR: dir }, out), 0);
  assert.equal(new BetaUpdateStore(dir).current(), undefined);
  await assert.rejects(publishBetaCli(['--installer', file, '--bogus'], { COMMUNITY_DATA_DIR: dir }, out), /Unknown option/);
});

test('publish CLI: only the beta workflow installer, under its own name, can be published', async () => {
  const dir = tmp('beta-cli-name-');
  const env = { COMMUNITY_DATA_DIR: dir };
  const out = { log: () => undefined };
  // A stable installer has a different app identity, so it must never reach testers through this channel.
  const stable = localInstaller('stable', 'RivalsClipper-Setup-0.5.1.exe');
  await assert.rejects(publishBetaCli(['--installer', stable.file], env, out), /SixStack-Beta-Setup-<version>\.exe/);
  await assert.rejects(publishBetaCli(['--installer', stable.file, '--version', '0.5.2-beta.9'], env, out), /SixStack-Beta-Setup-<version>\.exe/);
  const renamed = localInstaller('renamed', 'installer.exe');
  await assert.rejects(publishBetaCli(['--installer', renamed.file, '--version', '0.5.2-beta.9'], env, out), /not named/);
  const beta = localInstaller('beta', 'SixStack-Beta-Setup-0.5.2-beta.8.exe');
  await assert.rejects(publishBetaCli(['--installer', beta.file, '--version', '0.5.2-beta.9'], env, out), /does not match/);
  const other = localInstaller('other', 'SixStack-Beta-Setup-0.6.0.exe');
  await assert.rejects(publishBetaCli(['--installer', other.file], env, out), /not a SixStack Beta version/);
  assert.equal(new BetaUpdateStore(dir).current(), undefined, 'nothing was published');
  assert.equal(await publishBetaCli(['--installer', beta.file, '--version', '0.5.2-beta.8'], env, out), 0);
  assert.equal(new BetaUpdateStore(dir).current()!.version, '0.5.2-beta.8');
});

test('server: only versions the installed app runs as a beta can be published', () => withServer(async () => {
  const { file } = localInstaller('ver');
  for (const v of ['0.5.2', '0.5.3', '0.5.2-rc.1', '0.5.3-beta.1'])
    await assert.rejects(store().publishFile(file, { version: v }), /not a SixStack Beta version/, v);
  assert.equal(store().current(), undefined);
}));

// ---------- client ----------

interface Rig { updater: BetaUpdater; states: BetaUpdateState[]; spawned: string[][]; quits: number; busy: { gameRunning: boolean; clipping: boolean }; signedIn: { v: boolean }; dir: string }
async function rig(over: Partial<ConstructorParameters<typeof BetaUpdater>[0]> = {}, current = '0.5.2-beta.5'): Promise<Rig> {
  const me = await h.signIn('me');
  const signedIn = { v: true };
  const r: Rig = { states: [], spawned: [], quits: 0, busy: { gameRunning: false, clipping: false }, signedIn, dir: tmp("beta-dl-") } as unknown as Rig;
  r.updater = new BetaUpdater({
    currentVersion: current, downloadDir: r.dir, installDir: 'C:\\Program Files\\SixStack Beta', libraryFolder: () => 'D:\\Clips',
    busy: () => r.busy, quit: () => { r.quits++; }, onChange: (s) => r.states.push(s), platform: 'win32', packaged: true, pid: 4242,
    session: () => (signedIn.v ? { origin: h.base, token: me.token } : undefined),
    spawn: (cmd, args) => { r.spawned.push([cmd, ...args]); },
    ...over,
  });
  return r;
}

test('client: checking finds a newer beta and shows it without downloading or installing anything', () => withServer(async () => {
  const { file, bytes } = localInstaller('c1');
  await store().publishFile(file, { version: '0.5.2-beta.6', notes: 'Slow-mo sound fixed' });
  const r = await rig();
  const s = await r.updater.check();
  assert.equal(s.phase, 'available');
  assert.equal(s.latest, '0.5.2-beta.6');
  assert.equal(s.notes, 'Slow-mo sound fixed');
  assert.equal(s.channel, 'beta');
  assert.deepEqual(fs.readdirSync(r.dir), [], 'a check downloads nothing');
  assert.equal(r.spawned.length, 0);
  assert.equal(r.quits, 0);
  // Asking again changes nothing and never installs by itself.
  await r.updater.check(); await r.updater.idle();
  assert.equal(r.updater.status.phase, 'available');
  assert.equal(r.spawned.length, 0);
  void bytes;
}));

test('client: same or older, nothing published, signed out and a rejected session are all quiet', () => withServer(async () => {
  const r = await rig();
  assert.equal((await r.updater.check()).phase, 'up-to-date');
  const { file } = localInstaller('c2');
  await store().publishFile(file, { version: '0.5.2-beta.6' });
  const same = await rig({}, '0.5.2-beta.6');
  assert.equal((await same.updater.check()).phase, 'up-to-date');
  const newer = await rig({}, '0.5.2-beta.7');
  assert.equal((await newer.updater.check()).phase, 'up-to-date');
  const out = await rig();
  out.signedIn.v = false;
  const o = await out.updater.check();
  assert.equal(o.phase, 'up-to-date');
  assert.match(o.message!, /Sign in/);
  const stale = await rig({ session: () => ({ origin: h.base, token: 'revoked' }) });
  const st = await stale.updater.check();
  assert.equal(st.phase, 'up-to-date');
  assert.match(st.message!, /Sign in/);
}));

test('client: a newer version that is not a beta build is never offered or downloaded', () => withServer(async () => {
  // Written straight to the data directory, as an older publish tool or a hand edit could have left it.
  const bytes = installer('stable-ish');
  const s = store();
  fs.mkdirSync(s.dir, { recursive: true });
  fs.writeFileSync(s.installerFile(sha(bytes)), bytes);
  fs.writeFileSync(path.join(s.dir, 'manifest.json'), JSON.stringify({ version: '0.5.3', sha256: sha(bytes), size: bytes.length, notes: '', publishedAt: 1 }));
  assert.equal(s.current()?.version, '0.5.3');
  const r = await rig();
  const c = await r.updater.check();
  assert.equal(c.phase, 'error');
  assert.match(c.message!, /not a SixStack Beta build/);
  const i = await r.updater.install();
  assert.notEqual(i.phase, 'installing');
  assert.equal(r.spawned.length, 0);
  assert.equal(r.quits, 0);
  assert.deepEqual(fs.readdirSync(r.dir), [], 'nothing was downloaded');
}));

test('client: an unreachable server is an error message, not a crash', async () => {
  const states: BetaUpdateState[] = [];
  const u = new BetaUpdater({ currentVersion: '0.5.2-beta.5', downloadDir: tmp('beta-dl-'), installDir: 'C:\\App', libraryFolder: () => 'D:\\Clips', busy: () => ({ gameRunning: false, clipping: false }), quit() {}, onChange: (s) => states.push(s),
    session: () => ({ origin: 'http://127.0.0.1:9', token: 't' }), platform: 'win32', packaged: true });
  const s = await u.check();
  assert.equal(s.phase, 'error');
  assert.match(s.message!, /Could not check for beta updates/);
});

test('client: on confirmation it downloads, verifies the SHA-256 and starts the verified installer', () => withServer(async () => {
  const { file, bytes } = localInstaller('c3');
  await store().publishFile(file, { version: '0.5.2-beta.6' });
  const r = await rig();
  await r.updater.check();
  assert.equal(r.spawned.length, 0);
  const s = await r.updater.install();
  assert.equal(s.phase, 'installing');
  assert.equal(r.quits, 1);
  assert.ok(r.states.some((x) => x.phase === 'downloading'));
  assert.ok(r.states.some((x) => x.phase === 'ready'));
  const saved = path.join(r.dir, 'SixStack-Beta-Setup-0.5.2-beta.6.exe');
  assert.equal(sha(fs.readFileSync(saved)), sha(bytes));
  assert.equal(r.spawned.length, 1);
  assert.match(r.spawned[0][0], /powershell\.exe$/i);
  const script = Buffer.from(r.spawned[0].at(-1)!, 'base64').toString('utf16le');
  assert.ok(script.includes(sha(bytes)) && script.includes(String(bytes.length)), 'the helper re-checks the exact hash and size after the app exits');
  assert.ok(script.includes('/S'));
  // The helper is handed exactly the saved SixStack-Beta-Setup-<version>.exe (the path travels base64-encoded), waits for this app's pid, and runs it silently and relaunches it.
  const encoded = /FromBase64String\('([A-Za-z0-9+/=]+)'\)/.exec(script)?.[1];
  assert.ok(encoded, 'the installer path is passed as data');
  assert.equal(Buffer.from(encoded!, 'base64').toString('utf8'), path.resolve(saved));
  assert.equal(path.basename(saved), betaInstallerName('0.5.2-beta.6'));
  assert.match(script, /Get-Process -Id 4242\b/);
  assert.ok(script.indexOf('WaitForExit') < script.indexOf('ComputeHash') && script.indexOf('ComputeHash') < script.indexOf('Start-Process'), 'waits, then re-hashes, then starts');
  assert.match(script, /-ArgumentList '\/S','--updated','--force-run'/);
}));

test('client: a download that does not match its checksum is thrown away and never run', () => withServer(async () => {
  const { file, bytes } = localInstaller('c4');
  await store().publishFile(file, { version: '0.5.2-beta.6' });
  const flipped = Buffer.from(bytes); flipped[100] ^= 0xff;
  const r = await rig({ fetch: async (url, init) => {
    const real = await fetch(url, init as RequestInit);
    return url.includes('/installer') ? new Response(flipped, { status: 200, headers: { 'content-length': String(flipped.length) } }) as never : real as never;
  } });
  await r.updater.check();
  const s = await r.updater.install();
  assert.equal(s.phase, 'error');
  assert.match(s.message!, /checksum/);
  assert.deepEqual(fs.readdirSync(r.dir), []);
  assert.equal(r.spawned.length, 0);
  assert.equal(r.quits, 0);
}));

test('client: a file of the wrong size is refused, whether short or long', () => withServer(async () => {
  const { file, bytes } = localInstaller('c5');
  await store().publishFile(file, { version: '0.5.2-beta.6' });
  for (const body of [bytes.subarray(0, bytes.length - 10), Buffer.concat([bytes, Buffer.from('extra')])]) {
    const r = await rig({ fetch: async (url, init) => url.includes('/installer') ? new Response(body, { status: 200 }) as never : (await fetch(url, init as RequestInit)) as never });
    await r.updater.check();
    const s = await r.updater.install();
    assert.equal(s.phase, 'error', `${body.length} bytes`);
    assert.deepEqual(fs.readdirSync(r.dir), []);
    assert.equal(r.spawned.length, 0);
  }
}));

test('client: a download that cannot be written fails cleanly instead of crashing', () => withServer(async () => {
  const { file } = localInstaller('w1');
  await store().publishFile(file, { version: '0.5.2-beta.6' });
  const r = await rig();
  // The installer's .part path is a directory, so the write stream errors as soon as it opens.
  fs.mkdirSync(path.join(r.dir, 'SixStack-Beta-Setup-0.5.2-beta.6.exe.part'));
  await r.updater.check();
  const s = await r.updater.install();
  assert.equal(s.phase, 'error');
  assert.match(s.message!, /Download failed/);
  assert.equal(r.spawned.length, 0);
}));

test('client: a newer beta published mid-update asks to check again instead of installing something unexpected', () => withServer(async () => {
  const a = localInstaller('d1'), b = localInstaller('d2');
  await store().publishFile(a.file, { version: '0.5.2-beta.6' });
  const r = await rig();
  await r.updater.check();
  await store().publishFile(b.file, { version: '0.5.2-beta.7' });
  const s = await r.updater.install();
  assert.equal(s.phase, 'error');
  assert.match(s.message!, /different beta was published/);
  assert.equal(r.spawned.length, 0);
  assert.equal((await r.updater.check()).latest, '0.5.2-beta.7');
}));

test('client: while the game is open or a clip is saving it waits, and only runs once confirmed and idle', () => withServer(async () => {
  const { file } = localInstaller('c6');
  await store().publishFile(file, { version: '0.5.2-beta.6' });
  const r = await rig();
  r.busy.gameRunning = true;
  await r.updater.check();
  const s = await r.updater.install();
  assert.equal(s.phase, 'waiting');
  assert.equal(r.spawned.length, 0);
  await r.updater.idle();
  assert.equal(r.spawned.length, 0, 'still busy');
  r.busy.gameRunning = false;
  await r.updater.idle();
  assert.equal(r.spawned.length, 1);
  assert.equal(r.quits, 1);
}));

test('client: "Don\'t install yet" cancels a waiting install for good', () => withServer(async () => {
  const { file } = localInstaller('c7');
  await store().publishFile(file, { version: '0.5.2-beta.6' });
  const r = await rig();
  r.busy.clipping = true;
  await r.updater.check();
  assert.equal((await r.updater.install()).phase, 'waiting');
  assert.equal(r.updater.cancel().phase, 'ready');
  r.busy.clipping = false;
  await r.updater.idle();
  assert.equal(r.spawned.length, 0);
}));

test('client: the cached installer is hashed again before it runs, so a swapped file never launches', () => withServer(async () => {
  const { file } = localInstaller('c8');
  await store().publishFile(file, { version: '0.5.2-beta.6' });
  const r = await rig();
  r.busy.clipping = true;
  await r.updater.check();
  await r.updater.install();
  fs.writeFileSync(path.join(r.dir, 'SixStack-Beta-Setup-0.5.2-beta.6.exe'), Buffer.concat([Buffer.from('MZ'), Buffer.alloc(1_500_040, 7)]));
  r.busy.clipping = false;
  await r.updater.idle();
  assert.equal(r.spawned.length, 0);
  assert.equal(r.updater.status.phase, 'error');
}));

test('client: a source checkout, a non-Windows OS and a library inside the app folder do not install', () => withServer(async () => {
  const { file } = localInstaller('c9');
  await store().publishFile(file, { version: '0.5.2-beta.6' });
  for (const [over, why] of [[{ packaged: false }, /runs from source/], [{ platform: 'linux' as const }, /Windows only/], [{ libraryFolder: () => 'C:\\Program Files\\SixStack Beta\\clips' }, /inside the app folder/]] as const) {
    const r = await rig(over);
    await r.updater.check();
    const s = await r.updater.install();
    assert.equal(s.phase, 'error');
    assert.match(s.message!, why);
    assert.equal(r.spawned.length, 0);
    assert.deepEqual(fs.readdirSync(r.dir), []);
  }
}));

test('client: shutting down never starts a beta install that was not confirmed, or one queued while the game was open', () => withServer(async () => {
  const { file } = localInstaller('c10');
  await store().publishFile(file, { version: '0.5.2-beta.6' });
  const unconfirmed = await rig();
  await unconfirmed.updater.check();
  assert.equal(await unconfirmed.updater.onQuit(), false);
  assert.equal(unconfirmed.spawned.length, 0);
  const queued = await rig();
  queued.busy.gameRunning = true;
  await queued.updater.check();
  await queued.updater.install();
  assert.equal(await queued.updater.onQuit(), false, 'the game was open when the app closed');
  assert.equal(queued.spawned.length, 0);
}));

test('stable builds keep the GitHub updater: the beta updater is only wired for beta versions', () => {
  const main = fs.readFileSync(path.join(__dirname, '../../src/main/main.ts'), 'utf8');
  assert.match(main, /const updater: UpdaterLike = beta\s*\?\s*new BetaUpdater\(/);
  assert.match(main, /:\s*new Updater\(\{/);
  assert.doesNotMatch(fs.readFileSync(path.join(__dirname, '../../src/main/updater.ts'), 'utf8'), /beta-update|BetaUpdater|\/v1\/beta/);
});
