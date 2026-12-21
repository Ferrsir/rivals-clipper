import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { CONSENT_COPY, communityEnabled } from '../src/shared/community';
import type { ClipSidecar } from '../src/shared/types';
import { pickAutoShare } from '../src/main/community/auto-share';
import { CommunityClient, CommunityError, startLoopback } from '../src/main/community/client';
import { registerCommunityIpc } from '../src/main/community/ipc';
import { CommunityStore, sanitizeCommunity } from '../src/main/community/settings';
import { TokenStore } from '../src/main/community/token-store';
import { harness, mp4, type Harness } from './helpers/community-server';

const consent = (over: Record<string, unknown> = {}) => ({ textVersion: CONSENT_COPY.version, acceptedAt: Date.now(), ownsContent: true, understandsNamesVisible: true, ...over });

function sidecar(id: string, over: Partial<ClipSidecar> = {}): ClipSidecar {
  return { version: 1, id, videoFile: '', createdAt: 1000, startTimeEpoch: 0, durationMs: 10000, trigger: 'auto', hero: 'Storm', match: {} as never, events: [], ultUsedBeforeKills: false, video: { width: 1920, height: 1080, fps: 60 }, audioTracks: [], useMic: false, score: 10, tags: [], scoreBreakdown: {}, ...over } as ClipSidecar;
}

interface Rig { h: Harness; client: CommunityClient; store: CommunityStore; tmp: string; lib: string; staging: string; clips: Map<string, ClipSidecar>; calls: { copy: number; fetch: number }; ipcHandlers: Map<string, (e: unknown, ...a: any[]) => any>; cleanup(): Promise<void>; addClip(id: string, over?: Partial<ClipSidecar>, video?: Buffer): ClipSidecar }

async function rig(opts: { noServerThumbs?: boolean; env?: Record<string, string>; copyOverride?: (video: string, dir: string) => Promise<string>; makeCover?: (video: string, out: string) => Promise<boolean>; fetchImpl?: typeof fetch } = {}): Promise<Rig> {
  const h = await harness(opts.env, opts.noServerThumbs ? { thumbnailer: null } : {});
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'community-client-'));
  const lib = path.join(tmp, 'library'); const staging = path.join(tmp, 'staging');
  fs.mkdirSync(lib);
  const store = new CommunityStore(path.join(tmp, 'community.json'));
  store.update((s) => { s.serverUrl = h.base; });
  let token: string | undefined;
  const clips = new Map<string, ClipSidecar>();
  const calls = { copy: 0, fetch: 0 };
  const realFetch = opts.fetchImpl ?? fetch;
  const client = new CommunityClient({
    store, tokens: { get: () => token, set: (t) => { token = t; }, clear: () => { token = undefined; } },
    stagingDir: staging,
    fetch: ((...a: Parameters<typeof fetch>) => { calls.fetch++; return realFetch(...a); }) as typeof fetch,
    // The "browser": hit the provider callback with a fake code, then follow the redirect to the loopback listener.
    openExternal: async (url) => {
      const state = new URL(url).searchParams.get('state')!;
      const cb = await fetch(`${h.base}/v1/auth/callback?code=${encodeURIComponent('fake:me:Meeee:m@x.io')}&state=${state}`, { redirect: 'manual' });
      void fetch(cb.headers.get('location')!);
    },
    findClipFile: (id) => clips.get(id)?.videoFile,
    makeCover: opts.makeCover,
    readClip: (videoFile) => { const c = [...clips.values()].find((x) => x.videoFile === videoFile); if (!c) throw new Error('That file is not a clip in your library.'); return { videoFile, sidecar: c }; },
    makeShareCopy: async (video, dir) => {
      calls.copy++;
      if (opts.copyOverride) return opts.copyOverride(video, dir);
      const out = path.join(dir, path.basename(video).replace('.mp4', '_gameonly.mp4'));
      fs.writeFileSync(out, mp4(7)); // a re-rendered copy, deliberately different from the original
      return out;
    },
  });
  const ipcHandlers = new Map<string, (e: unknown, ...a: any[]) => any>();
  return {
    h, client, store, tmp, lib, staging, clips, calls, ipcHandlers,
    addClip(id, over = {}, video = mp4(12)) { const f = path.join(lib, `${id}.mp4`); fs.writeFileSync(f, video); const c = sidecar(id, { videoFile: f, ...over }); clips.set(id, c); return c; },
    async cleanup() { await h.close(); fs.rmSync(tmp, { recursive: true, force: true }); },
  };
}

/** Sign in and finish the first-time account step, like the app does. */
async function signInDone(client: CommunityClient) {
  const out = await client.signIn('fake');
  const account = out.account.setupDone ? out.account : await client.setupAccount({ displayName: 'Meeee', ageConfirmed: true, acceptTerms: true, acceptPrivacy: true });
  return { account, restored: out.restored };
}

test('flag: off in shipped builds, on only for beta/explicit opt-in with a server URL', () => {
  assert.equal(communityEnabled({ beta: false, serverUrl: 'https://aurora.example.com' }), false);
  assert.equal(communityEnabled({ beta: true }), false);
  assert.equal(communityEnabled({ beta: true, serverUrl: 'ftp://x' }), false);
  assert.equal(communityEnabled({ beta: true, serverUrl: 'https://aurora.example.com' }), true);
  assert.equal(communityEnabled({ beta: false, serverUrl: 'https://aurora.example.com', env: { SIXSTACK_COMMUNITY: '1' } }), true);
});

test('end to end: sign in (loopback), publish a COPY, view page, unpublish, delete purges the server file; local file untouched', async () => {
  const r = await rig();
  try {
    const clip = r.addClip('c1');
    const before = fs.readFileSync(clip.videoFile);
    assert.equal(r.client.signedIn(), false);
    await assert.rejects(r.client.signIn('nope'), /not available/);
    const { account } = await signInDone(r.client);
    assert.equal(account.displayName, 'Meeee');
    assert.equal(r.client.signedIn(), true);

    const out = await r.client.publish({ videoFile: clip.videoFile, title: 'My penta', hero: 'Storm', visibility: 'public', consent: consent() });
    const page = await fetch(out.pageUrl);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /My penta/);
    const stored = r.h.db.prepare('SELECT storage_key k, size_bytes s FROM clips').get() as { k: string; s: number };
    assert.deepEqual(r.h.storage.read(stored.k), mp4(7), 'the server holds the share copy, not the library original');
    assert.notDeepEqual(r.h.storage.read(stored.k), before);
    assert.deepEqual(fs.readFileSync(clip.videoFile), before, 'library original untouched');
    assert.deepEqual(fs.readdirSync(r.staging), [], 'staging copy removed');
    assert.equal(r.store.get().shared.c1.cloudId.length > 5, true);
    await assert.rejects(r.client.publish({ videoFile: clip.videoFile, title: 'Again', visibility: 'public', consent: consent() }), /already shared/);

    await r.client.unpublish('c1');
    assert.equal((await fetch(out.pageUrl)).status, 404);
    assert.equal(r.store.get().shared.c1.visibility, 'private');
    await r.client.deleteShared('c1');
    assert.equal(fs.existsSync(r.h.storage.path(stored.k)), false, 'deletion purged the stored copy');
    assert.equal(r.store.get().shared.c1, undefined);
    assert.deepEqual(fs.readFileSync(clip.videoFile), before, 'local file still untouched after delete');
    await assert.rejects(r.client.unpublish('c1'), /not shared/);

    const mine = await r.client.mine();
    assert.equal(mine.clips.length, 0);
    await r.client.signOut();
    assert.equal(r.client.signedIn(), false);
  } finally { await r.cleanup(); }
});

test('consent gating: nothing is copied or sent unless both boxes are ticked with the current wording', async () => {
  const r = await rig();
  try {
    const clip = r.addClip('c1');
    await signInDone(r.client);
    const base = r.calls.fetch;
    const tries: Array<Record<string, unknown>> = [{ ownsContent: false }, { understandsNamesVisible: false }, { textVersion: 'old' }, { acceptedAt: 0 }];
    for (const t of tries) {
      await assert.rejects(r.client.publish({ videoFile: clip.videoFile, title: 'T', visibility: 'public', consent: consent(t) as never }), (e: CommunityError) => e.code === 'consent_required');
    }
    await assert.rejects(r.client.publish({ videoFile: clip.videoFile, title: 'T', visibility: 'public', consent: undefined as never }));
    await assert.rejects(r.client.publish({ videoFile: clip.videoFile, title: '  ', visibility: 'public', consent: consent() }), (e: CommunityError) => e.code === 'consent_required');
    await assert.rejects(r.client.publish({ videoFile: clip.videoFile, title: 'T', visibility: 'private' as never, consent: consent() }));
    assert.equal(r.calls.copy, 0, 'no share copy was even made');
    assert.equal(r.calls.fetch, base, 'no request was sent');
    assert.equal(fs.existsSync(r.staging), false);
  } finally { await r.cleanup(); }
});

test('publish requires sign-in and a library clip; never uploads the original or a file outside staging', async () => {
  const r1 = await rig();
  try {
    const clip = r1.addClip('c1');
    await assert.rejects(r1.client.publish({ videoFile: clip.videoFile, title: 'T', visibility: 'public', consent: consent() }), (e: CommunityError) => e.code === 'signed_out');
    await signInDone(r1.client);
    await assert.rejects(r1.client.publish({ videoFile: '/etc/passwd', title: 'T', visibility: 'public', consent: consent() }), /not a clip in your library/);
  } finally { await r1.cleanup(); }
  const originals: string[] = [];
  const r2 = await rig({ copyOverride: async (video) => { originals.push(video); return video; } });
  try {
    const clip = r2.addClip('c1');
    await signInDone(r2.client);
    await assert.rejects(r2.client.publish({ videoFile: clip.videoFile, title: 'T', visibility: 'public', consent: consent() }), (e: CommunityError) => e.code === 'not_a_copy');
    assert.equal(fs.existsSync(clip.videoFile), true, 'the original is not deleted by cleanup');
    assert.equal(r2.h.db.prepare('SELECT COUNT(*) n FROM clips').get()!.n, 0);
  } finally { await r2.cleanup(); }
});

test('failure after the cloud clip is created leaves no cloud clip; cancel mid-upload does too', async () => {
  const r = await rig({ env: { COMMUNITY_MAX_CLIP_SECONDS: '5' } });
  try {
    const clip = r.addClip('c1');
    await signInDone(r.client);
    await assert.rejects(r.client.publish({ videoFile: clip.videoFile, title: 'Too long', visibility: 'public', consent: consent() }), (e: CommunityError) => e.code === 'clip_too_long');
    assert.equal(r.store.get().shared.c1, undefined);
    assert.equal((r.h.db.prepare(`SELECT COUNT(*) n FROM clips WHERE upload_state!='deleted'`).get() as { n: number }).n, 0);
    assert.deepEqual(fs.readdirSync(r.staging), []);
  } finally { await r.cleanup(); }
  const ctl = new AbortController();
  let rr: Rig | undefined;
  rr = await rig({ fetchImpl: ((url: string, init?: RequestInit) => { if (init?.method === 'PUT') { ctl.abort(); } return fetch(url, init); }) as typeof fetch });
  try {
    const clip = rr.addClip('c1');
    await signInDone(rr.client);
    await assert.rejects(rr.client.publish({ videoFile: clip.videoFile, title: 'T', visibility: 'public', consent: consent() }, { signal: ctl.signal }), (e: CommunityError) => e.code === 'cancelled');
    assert.equal((rr.h.db.prepare(`SELECT COUNT(*) n FROM clips WHERE upload_state!='deleted'`).get() as { n: number }).n, 0, 'cancel mid-upload leaves no cloud clip');
    assert.deepEqual(fs.readdirSync(rr.staging), []);
  } finally { await rr.cleanup(); }
});

test('offline server: friendly error, clips unaffected, signed-out app unaffected', async () => {
  const r = await rig();
  try {
    const clip = r.addClip('c1');
    await signInDone(r.client);
    await r.h.close();
    await assert.rejects(r.client.mine(), (e: CommunityError) => e.code === 'offline');
    await assert.rejects(r.client.publish({ videoFile: clip.videoFile, title: 'T', visibility: 'public', consent: consent() }), (e: CommunityError) => e.code === 'offline');
    assert.equal(fs.existsSync(clip.videoFile), true);
    assert.deepEqual(fs.readdirSync(r.staging), []);
  } finally { fs.rmSync(r.tmp, { recursive: true, force: true }); }
});

test('an expired/revoked session clears the local token', async () => {
  const r = await rig();
  try {
    await signInDone(r.client);
    r.h.db.exec('DELETE FROM sessions');
    await assert.rejects(r.client.mine(), (e: CommunityError) => e.status === 401);
    assert.equal(r.client.signedIn(), false);
  } finally { await r.cleanup(); }
});

test('delete account via the client wipes server data and local share records', async () => {
  const r = await rig();
  try {
    const clip = r.addClip('c1');
    await signInDone(r.client);
    await r.client.publish({ videoFile: clip.videoFile, title: 'T', visibility: 'public', consent: consent() });
    const gone = await r.client.deleteAccount();
    assert.equal(gone.graceDays, 30);
    assert.deepEqual(r.store.get().shared, {});
    assert.equal(r.client.signedIn(), false);
    assert.equal(fs.readdirSync(`${r.h.dir}/objects`).length, 2, 'video + thumbnail are kept only for the 30-day undo window');
    r.h.clock.t += 31 * 86_400_000;
    r.h.app.sweep();
    assert.equal(fs.readdirSync(`${r.h.dir}/objects`).length, 0);
  } finally { await r.cleanup(); }
});

test('report and block through the client', async () => {
  const r = await rig();
  try {
    await signInDone(r.client);
    const other = await r.h.signIn('other', 'Other');
    const pub = await r.h.publish(other.token);
    assert.equal((await r.client.report('clip', pub.id, 'spam', 'meh') as { ok: boolean }).ok, true);
    await r.client.block(other.id);
    await assert.rejects(r.client.report('clip', pub.id, 'spam'), /not found/i, 'blocked content is hidden from the blocker');
  } finally { await r.cleanup(); }
});

test('IPC: disabled builds expose only {enabled:false}; enabled builds require consent for auto-share', async () => {
  const r = await rig();
  try {
    let on = false;
    const clip1 = r.addClip('c1');
    const ctl = registerCommunityIpc({ ipc: { handle: (ch, fn) => r.ipcHandlers.set(ch, fn) }, client: r.client, store: r.store, enabled: () => on, allClips: () => [...r.clips.values()] });
    const call = (ch: string, ...a: unknown[]) => Promise.resolve().then(() => r.ipcHandlers.get(ch)!({}, ...a));
    assert.deepEqual(await call('community:state'), { enabled: false });
    await assert.rejects(call('community:publish', { videoFile: clip1.videoFile }), /not enabled/);
    await assert.rejects(call('community:signIn', 'fake'), /not enabled/);
    assert.equal(await ctl.onClipsChanged(), undefined);
    on = true;
    const st = await call('community:state');
    assert.equal(st.enabled, true); assert.equal(st.signedIn, false); assert.deepEqual(st.providers, ['fake']);
    assert.equal(st.autoShare.enabled, false, 'auto-share is off by default');
    assert.equal(st.autoShare.topX, 5, 'owner default: top 5');
    assert.equal(st.autoShare.visibility, 'unlisted');
    assert.equal(st.copy.version, CONSENT_COPY.version);
    const signedIn = await call('community:signIn', 'fake');
    assert.equal(signedIn.account.setupDone, false, 'a new account must finish creation first');
    await call('community:setup', { displayName: 'MyTester', ageConfirmed: true, acceptTerms: true, acceptPrivacy: true });
    // Publish through IPC enforces consent in the main process, whatever the renderer sends.
    await assert.rejects(call('community:publish', { videoFile: clip1.videoFile, title: 'T', visibility: 'public', consent: { textVersion: CONSENT_COPY.version, ownsContent: true } }), /Confirm the publishing statements/);
    assert.equal(r.calls.copy, 0);
    await assert.rejects(call('community:setAutoShare', { enabled: true, topX: 2, consent: consent({ understandsNamesVisible: false }) }), /Confirm the publishing statements/);
    assert.equal(r.store.get().autoShare.enabled, false);
    const pub = await call('community:publish', { videoFile: clip1.videoFile, title: 'Via IPC', hero: 'Storm', visibility: 'unlisted', consent: consent() });
    assert.match(pub.pageUrl, /\/c\//);
    const resolveLink = (value: unknown) => call('community:clipLinkId', value);
    const url = new URL(pub.pageUrl);
    const before = r.calls.fetch;
    for (const invalid of [null, {}, url.pathname, 'https://example.org' + url.pathname,
      url.origin + '.example.org' + url.pathname, url.origin + '@example.org' + url.pathname,
      url.origin + '/other/..' + url.pathname, url.origin + '/c/%2F', pub.pageUrl.slice(0, -1),
      pub.pageUrl + 'x', pub.pageUrl + '?x', pub.pageUrl + '#x', pub.pageUrl + '/more']) {
      await assert.rejects(resolveLink(invalid), /Paste a clip link/);
    }
    const linkedId = await resolveLink(' ' + pub.pageUrl + ' ');
    assert.equal(linkedId, pub.cloudId);
    assert.equal(r.calls.fetch, before);
    assert.equal((await call('community:clip', linkedId)).id, linkedId);
    await call('community:delete', clip1.id);
    await assert.rejects(call('community:clip', await resolveLink(pub.pageUrl)), /Clip not found/);
  } finally { await r.cleanup(); }
});

test('auto-share: picks top X by rating then score, off by default, needs consent, no resharing, honours quota', async () => {
  const clips = [sidecar('a', { score: 50 }), sidecar('b', { score: 10, rating: 5 }), sidecar('c', { score: 90 }), sidecar('d', { score: 20, rating: 3 }), sidecar('e', { score: 80 })];
  assert.deepEqual(pickAutoShare(clips, 3, {}).map((c) => c.id), ['b', 'd', 'c'], 'rated clips first, then score');
  assert.deepEqual(pickAutoShare(clips, 3, { b: {} }).map((c) => c.id), ['d', 'c'], 'already shared clips inside the top X are not re-sent and do not pull in extras');
  assert.deepEqual(pickAutoShare(clips, 0, {}), []);

  const r = await rig({ env: { COMMUNITY_QUOTA_CLIPS: '2' } });
  try {
    for (const c of clips) r.addClip(c.id, { score: c.score, rating: c.rating });
    const ctl = registerCommunityIpc({ ipc: { handle: (ch, fn) => r.ipcHandlers.set(ch, fn) }, client: r.client, store: r.store, enabled: () => true, allClips: () => [...r.clips.values()] });
    const call = (ch: string, ...a: unknown[]) => Promise.resolve().then(() => r.ipcHandlers.get(ch)!({}, ...a));
    await signInDone(r.client);
    assert.deepEqual(await ctl.onClipsChanged(), undefined, 'off by default: nothing happens');
    assert.deepEqual(await call('community:autoShareNow'), { shared: 0, skipped: [] });
    assert.equal(r.h.db.prepare('SELECT COUNT(*) n FROM clips').get()!.n, 0);
    assert.equal((await call('community:setAutoShare', { enabled: true, topX: 3, visibility: 'unlisted', consent: consent() })).enabled, true);
    const res = await ctl.onClipsChanged();
    assert.equal(res!.shared, 2, 'quota of 2 stops the third');
    assert.equal(res!.skipped.length, 1);
    assert.deepEqual(Object.keys(r.store.get().shared).sort(), ['b', 'd']);
    assert.equal(Object.values(r.store.get().shared).every((s) => s.auto && s.visibility === 'unlisted'), true);
    assert.equal((await ctl.onClipsChanged())!.shared, 0, 'nothing is shared twice');
    await r.client.deleteShared('b');
    assert.deepEqual(r.store.get().withdrawn, ['b']);
    assert.equal((await ctl.onClipsChanged())!.shared, 0, 'a clip deleted from the community is never auto-shared again');
    assert.equal(r.store.get().shared.b, undefined);
    await call('community:setAutoShare', { enabled: false, topX: 3 });
    assert.equal(r.store.get().autoShare.enabled, false);
    assert.equal(r.store.get().autoShare.consent, undefined, 'turning it off clears the stored consent');
  } finally { await r.cleanup(); }
});

test('settings: auto-share cannot be enabled without a consent record; bad values are clamped', () => {
  const s = sanitizeCommunity({ serverUrl: 'https://x.example:1/', autoShare: { enabled: true, topX: 9999, visibility: 'bogus' }, shared: { a: { cloudId: 'c', pageUrl: 'p', visibility: 'public' }, b: { cloudId: 1 } } });
  assert.equal(s.autoShare.enabled, false);
  assert.equal(s.autoShare.topX, 50);
  assert.equal(s.autoShare.visibility, 'unlisted');
  assert.equal(s.serverUrl, 'https://x.example:1');
  assert.deepEqual(Object.keys(s.shared), ['a']);
});

test('token store: encrypted when the OS allows, never plain text when it does not', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tok-'));
  try {
    const crypto = (avail: boolean) => ({ available: () => avail, encrypt: (s: string) => Buffer.from('ENC:' + s.split('').reverse().join('')), decrypt: (b: Buffer) => b.toString().slice(4).split('').reverse().join('') });
    const f = path.join(dir, 's.bin');
    const a = new TokenStore(f, crypto(true)); a.set('secret-token');
    assert.equal(fs.readFileSync(f).toString().includes('secret-token'), false);
    assert.equal(new TokenStore(f, crypto(true)).get(), 'secret-token');
    a.clear(); assert.equal(fs.existsSync(f), false);
    const g = path.join(dir, 'plain.bin');
    const b = new TokenStore(g, crypto(false)); b.set('t'); assert.equal(fs.existsSync(g), false); assert.equal(b.get(), 't');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('loopback listener only accepts /cb with a ticket and times out', async () => {
  const l = await startLoopback(60_000);
  assert.equal((await fetch(l.redirectUri.replace('/cb', '/other') + '?ticket=x')).status, 404);
  assert.equal((await fetch(l.redirectUri)).status, 404);
  assert.equal((await fetch(l.redirectUri + '?ticket=abc')).status, 200);
  assert.equal(await l.ticket, 'abc');
  l.close();
  const t = await startLoopback(20);
  await assert.rejects(t.ticket, /timed out/);
  t.close();
});

test('server URL must be https (plain http only for loopback dev); credentials in the URL are refused', async () => {
  const { isAllowedServerUrl } = await import('../src/shared/community');
  const { resolveServerUrl } = await import('../src/main/community/settings');
  for (const ok of ['https://aurora-server.tail56439f.ts.net:8443', 'https://example.com/', 'http://127.0.0.1:8787', 'http://localhost:3000', 'http://[::1]:8787']) assert.equal(isAllowedServerUrl(ok), true, ok);
  for (const bad of ['http://aurora.example.com', 'http://192.168.1.5:8787', 'http://127.0.0.1.evil.com', 'https://user:pw@example.com', 'ftp://example.com', 'javascript:alert(1)', '', undefined, 42]) assert.equal(isAllowedServerUrl(bad), false, String(bad));
  assert.equal(communityEnabled({ beta: true, serverUrl: 'http://aurora.example.com:8787' }), false);
  assert.equal(communityEnabled({ beta: true, serverUrl: 'https://aurora.example.com' }), true);
  assert.equal(resolveServerUrl(sanitizeCommunity({ serverUrl: 'http://evil.example.com' }), {}), undefined);
  assert.equal(resolveServerUrl(sanitizeCommunity({}), { SIXSTACK_COMMUNITY_URL: 'http://evil.example.com' }), undefined);
  assert.equal(resolveServerUrl(sanitizeCommunity({ serverUrl: 'https://x.example.com//' }), {}), 'https://x.example.com');
  const r = await rig();
  try {
    r.store.update((s) => { s.serverUrl = 'http://evil.example.com'; });
    await assert.rejects(r.client.providers(), /No community server is configured/);
  } finally { await r.cleanup(); }
});

test('client: loopback shows a styled success page and fails fast with the server error code', async () => {
  const loop = await startLoopback(5000);
  const page = await (await fetch(loop.redirectUri + '?ticket=abc')).text();
  assert.match(page, /You are signed in/); assert.match(page, /return to SixStack/);
  assert.equal(await loop.ticket, 'abc');
  loop.close();
  const bad = await startLoopback(5000);
  const failed = bad.ticket.then(() => 'no', (e: CommunityError) => `${e.code}|${e.message}`);
  const body = await (await fetch(bad.redirectUri + '?error=not_allowed')).text();
  assert.match(body, /private beta list/); assert.match(body, /go back to SixStack/);
  assert.match(await failed, /^not_allowed\|This account is not on the private beta list/);
  bad.close();
});

test('feed v2: publish sends Finals + Assists and the clip cover; older shares get their cover on the next My clips refresh', async () => {
  const r = await rig({ noServerThumbs: true });
  try {
    await signInDone(r.client);
    const COVER = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0, 9, 9, 9, 9, 0xff, 0xd9]);
    const ev = (...t: string[]) => t.map((type, i) => ({ type, at: i })) as ClipSidecar['events'];
    const withCover = r.addClip('c1', { hero: 'Deadpool', events: ev('kill', 'assist', 'assist') });
    fs.writeFileSync(withCover.videoFile.replace('.mp4', '.cover.jpg'), COVER);
    const shared = await r.client.publish({ videoFile: withCover.videoFile, title: 'Deadpool · 1 Final · 2 Assists', hero: 'Deadpool', visibility: 'public', consent: consent() });
    const mine = await r.client.mine();
    const first = mine.clips.find((c) => c.id === shared.cloudId) as any;
    assert.deepEqual([first.finals, first.assists, first.hasThumb], [1, 2, true], 'counts come from the clip file; the server had no ffmpeg, the cover came from the app');
    const stored = r.h.db.prepare('SELECT thumb_key k FROM clips WHERE id=?').get(shared.cloudId) as { k: string };
    assert.deepEqual(r.h.storage.readThumb(stored.k), COVER);
    // A clip shared before covers existed (no cover at share time), then the cover appears: mine() sends it once.
    const late = r.addClip('c2', { hero: 'Storm', events: ev('kill') });
    const s2 = await r.client.publish({ videoFile: late.videoFile, title: 'Storm · 1 Final', visibility: 'public', consent: consent() });
    assert.equal((await r.client.mine()).clips.find((c) => c.id === s2.cloudId)!.hasThumb, false);
    fs.writeFileSync(late.videoFile.replace('.mp4', '.cover.jpg'), COVER);
    assert.equal((await r.client.mine()).clips.find((c) => c.id === s2.cloudId)!.hasThumb, true);
    // An oversized or missing cover never blocks sharing.
    const big = r.addClip('c3', { events: [] });
    fs.writeFileSync(big.videoFile.replace('.mp4', '.cover.jpg'), Buffer.alloc(950_000, 1));
    const s3 = await r.client.publish({ videoFile: big.videoFile, title: 'No cover', visibility: 'unlisted', consent: consent() });
    assert.equal((await r.client.mine()).clips.find((c) => c.id === s3.cloudId)!.hasThumb, false);
    // Likes and renames go through the same session.
    assert.equal((await r.client.like(s2.cloudId, true)).stats.likes, 1);
    assert.equal((await r.client.like(s2.cloudId, false)).stats.likes, 0);
    assert.equal((await r.client.renameClip(s2.cloudId, '  New name ')).title, 'New name');
  } finally { await r.cleanup(); }
});

test('feed v2 IPC: share draft gives a default title from hero + Finals + Assists; a typed title is kept', async () => {
  const r = await rig();
  try {
    const ev = (...t: string[]) => t.map((type, i) => ({ type, at: i })) as ClipSidecar['events'];
    const a = r.addClip('d1', { hero: 'Deadpool', events: ev('kill', 'assist', 'assist') });
    const b = r.addClip('d2', { hero: 'Storm', events: ev('kill', 'kill'), userDetails: { title: 'My ace', updatedAt: 1 } as never });
    registerCommunityIpc({ ipc: { handle: (ch, fn) => r.ipcHandlers.set(ch, fn) }, client: r.client, store: r.store, enabled: () => true, allClips: () => [a, b] });
    const draft = (f: string) => r.ipcHandlers.get('community:shareDraft')!({}, f);
    assert.deepEqual(await draft(a.videoFile), { title: 'Deadpool · 1 Final · 2 Assists', hero: 'Deadpool', finals: 1, assists: 2, counts: '1 Final · 2 Assists' });
    assert.equal((await draft(b.videoFile)).title, 'My ace');
    await assert.rejects(() => draft('/not/in/library.mp4'), /not in your library/);
  } finally { await r.cleanup(); }
});

test('feed v2 thumbnail fallback: generates and uploads a staging cover when .cover.jpg is missing, leaving library untouched', async () => {
  const COVER = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0, 5, 5, 5, 5, 0xff, 0xd9]);
  const r = await rig({
    noServerThumbs: true,
    makeCover: async (_video, out) => { fs.writeFileSync(out, COVER); return true; },
  });
  try {
    await signInDone(r.client);
    const clip = r.addClip('overwolf-1', { hero: 'Magik', finals: 1, assists: 1 } as Partial<ClipSidecar>);
    const shared = await r.client.publish({ videoFile: clip.videoFile, title: 'Magik · 1 Final · 1 Assist', hero: 'Magik', visibility: 'public', consent: consent() });
    const mine = await r.client.mine();
    const row = mine.clips.find((c) => c.id === shared.cloudId)!;
    assert.equal(row.hasThumb, true);
    const stored = r.h.db.prepare('SELECT thumb_key k FROM clips WHERE id=?').get(shared.cloudId) as { k: string };
    assert.deepEqual(r.h.storage.readThumb(stored.k), COVER);
    assert.equal(fs.existsSync(clip.videoFile.replace('.mp4', '.cover.jpg')), false, 'library folder is not modified');
    assert.deepEqual(fs.readdirSync(r.staging), [], 'staging cover is cleaned up');
  } finally { await r.cleanup(); }
});
