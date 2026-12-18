import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { discordProvider, googleProvider } from '../server/src/oauth';
import { loadConfig } from '../server/src/config';
import { harness, mp4 } from './helpers/community-server';

test('config refuses to start without a signing secret', () => {
  assert.throws(() => loadConfig({}), /COMMUNITY_SIGNING_SECRET/);
  assert.throws(() => loadConfig({ COMMUNITY_SIGNING_SECRET: 'short' }), /COMMUNITY_SIGNING_SECRET/);
});

test('health and migrations apply on an empty database', async () => {
  const h = await harness();
  try {
    const r = await h.call('GET', '/health');
    assert.equal(r.status, 200);
    assert.deepEqual(r.json, { ok: true, schema: 2 });
  } finally { await h.close(); }
});

test('sign in via fake OAuth + PKCE, session works, sign out revokes it', async () => {
  const h = await harness();
  try {
    const { token } = await h.signIn('u1', 'Alice', 'a@example.com');
    const me = await h.call('GET', '/v1/me', { token });
    assert.equal(me.status, 200);
    assert.equal(me.json.displayName, 'Alice');
    assert.equal((await h.call('GET', '/v1/me')).status, 401);
    await h.call('DELETE', '/v1/auth/session', { token });
    assert.equal((await h.call('GET', '/v1/me', { token })).status, 401);
    // Signing in again finds the same account.
    const again = await h.signIn('u1', 'Other');
    assert.equal((await h.call('GET', '/v1/me', { token: again.token })).json.displayName, 'Alice');
  } finally { await h.close(); }
});

test('auth: wrong PKCE verifier, reused ticket, bad redirect, unknown provider and expired state are refused', async () => {
  const h = await harness();
  try {
    const crypto = await import('node:crypto');
    const verifier = 'v'.repeat(43);
    const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
    const mk = async () => {
      const s = await h.call('POST', '/v1/auth/start', { body: { provider: 'fake', challenge, clientRedirect: 'http://localhost:1234/cb' } });
      const cb = await h.call('GET', `/v1/auth/callback?code=fake:x:X&state=${s.json.state}`);
      return { s, ticket: new URL(cb.headers.get('location')!).searchParams.get('ticket') };
    };
    let t = await mk();
    assert.equal((await h.call('POST', '/v1/auth/token', { body: { ticket: t.ticket, verifier: 'w'.repeat(43) } })).status, 401);
    assert.equal((await h.call('POST', '/v1/auth/token', { body: { ticket: t.ticket, verifier } })).status, 401, 'ticket is single-use even after a failure');
    t = await mk();
    assert.equal((await h.call('POST', '/v1/auth/token', { body: { ticket: t.ticket, verifier } })).status, 200);
    assert.equal((await h.call('POST', '/v1/auth/token', { body: { ticket: t.ticket, verifier } })).status, 401);
    const bad = await h.call('POST', '/v1/auth/start', { body: { provider: 'fake', challenge, clientRedirect: 'https://evil.example/cb' } });
    assert.equal(bad.json.code, 'bad_redirect');
    assert.equal((await h.call('POST', '/v1/auth/start', { body: { provider: 'nope', challenge, clientRedirect: 'http://127.0.0.1:1/' } })).json.code, 'unknown_provider');
    const s = await h.call('POST', '/v1/auth/start', { body: { provider: 'fake', challenge, clientRedirect: 'http://127.0.0.1:1/' } });
    h.clock.t += 11 * 60_000;
    assert.equal((await h.call('GET', `/v1/auth/callback?code=fake:x:X&state=${s.json.state}`)).status, 400);
  } finally { await h.close(); }
});

test('session expiry', async () => {
  const h = await harness();
  try {
    const { token } = await h.signIn('u1');
    h.clock.t += h.config.sessionTtlMs - 1000;
    assert.equal((await h.call('GET', '/v1/me', { token })).status, 200);
    h.clock.t += 2000;
    assert.equal((await h.call('GET', '/v1/me', { token })).status, 401);
  } finally { await h.close(); }
});

test('allow list limits who can sign in; admins get the staff role', async () => {
  const h = await harness({ COMMUNITY_ALLOW: 'fake:ok,friend@example.com', COMMUNITY_ADMINS: 'fake:ok' });
  try {
    const ok = await h.signIn('ok');
    assert.equal((await h.call('GET', '/v1/me', { token: ok.token })).json.role, 'staff');
    const friend = await h.signIn('f2', 'F', 'friend@example.com');
    assert.equal((await h.call('GET', '/v1/me', { token: friend.token })).json.role, 'user');
    await assert.rejects(h.signIn('stranger'), /callback failed/);
  } finally { await h.close(); }
});

test('display names: unique case-insensitively, validated, profanity filtered', async () => {
  const h = await harness();
  try {
    const a = await h.signIn('a', 'Alice');
    const b = await h.signIn('b', 'Bobby');
    const patch = (token: string, displayName: string) => h.call('PATCH', '/v1/me', { token, body: { displayName } });
    assert.equal((await patch(b.token, 'ALICE')).json.code, 'name_taken');
    assert.equal((await patch(a.token, 'alice')).status, 200, 'own name, different case, is fine');
    assert.equal((await patch(b.token, 'x')).json.code, 'bad_name');
    assert.equal((await patch(b.token, 'sh1t_lord')).json.code, 'bad_name');
    assert.equal((await patch(b.token, 'Robert')).json.displayName, 'Robert');
    assert.equal((await h.call('PATCH', '/v1/me', { token: b.token, body: { role: 'staff' } })).json.code, 'unknown_field');
    // Provider names are never taken as consent to use a real name.
    const c = await h.signIn('c', 'Robert', undefined, { setup: false });
    assert.equal((await h.call('GET', '/v1/me', { token: c.token })).json.displayName, null);
    assert.equal((await h.setup(c.token, { displayName: 'robert' })).status, 409);
  } finally { await h.close(); }
});

test('publish: private until complete; public page + feed; consent record stored', async () => {
  const h = await harness();
  try {
    const { token, id: owner } = await h.signIn('a', 'Alice');
    const created = await h.call('POST', '/v1/clips', { token, body: { clipId: 'l1', title: 'Quad', visibility: 'public', consent: h.consent(), sizeBytes: mp4(10).length } });
    assert.equal(created.status, 201);
    const id = created.json.clip.id;
    assert.equal((await h.call('GET', `/v1/clips/${id}`)).status, 404, 'pending upload is not visible');
    assert.equal((await h.call('GET', `/c/${id}`)).status, 404);
    const up = await h.call(created.json.upload.method, created.json.upload.url, { body: mp4(10), headers: { 'content-type': 'video/mp4' } });
    assert.equal(up.status, 204);
    assert.equal((await h.call('GET', `/c/${id}`)).status, 404, 'uploaded but not completed is still not visible');
    const done = await h.call('POST', `/v1/clips/${id}/complete`, { token });
    assert.equal(done.status, 200);
    assert.equal(done.json.clip.moderation, 'approved', 'the uploader approves their own post');
    assert.equal(done.json.clip.durationMs, 10_000);
    const page = await h.call('GET', `/c/${id}`);
    assert.equal(page.status, 200);
    assert.match(page.text, /Quad/);
    assert.match(page.headers.get('content-security-policy')!, /default-src 'none'/);
    const media = /src="([^"]+)"/.exec(page.text)![1].replace(/&amp;/g, '&');
    const video = await fetch(media);
    assert.equal(video.status, 200);
    assert.equal((await video.arrayBuffer()).byteLength, mp4(10).length);
    const ranged = await fetch(media, { headers: { range: 'bytes=0-3' } });
    assert.equal(ranged.status, 206);
    assert.equal((await h.call('GET', '/v1/feed')).json.clips[0].id, id);
    const consent = h.db.prepare('SELECT * FROM consents WHERE clip_id=?').get(id) as any;
    assert.equal(consent.text_version, 'community-publish-1');
    assert.equal(consent.account_id, owner);
  } finally { await h.close(); }
});

test('publish refuses missing/false consent, wrong version, and unknown fields', async () => {
  const h = await harness();
  try {
    const { token } = await h.signIn('a');
    const body = (over: Record<string, unknown>) => ({ clipId: 'l', title: 'T', visibility: 'public', consent: h.consent(), sizeBytes: 100, ...over });
    const post = (b: unknown) => h.call('POST', '/v1/clips', { token, body: b });
    assert.equal((await post(body({ consent: { ...h.consent(), ownsContent: false } }))).json.code, 'consent_required');
    assert.equal((await post(body({ consent: { ...h.consent(), understandsNamesVisible: false } }))).json.code, 'consent_required');
    assert.equal((await post(body({ consent: { ...h.consent(), textVersion: 'old' } }))).json.code, 'consent_required');
    assert.equal((await post(body({ consent: undefined }))).status, 400);
    assert.equal((await post(body({ opponentNames: ['x'] }))).json.code, 'unknown_field');
    assert.equal((await post(body({ matchId: 'm' }))).json.code, 'unknown_field');
    assert.equal((await post(body({ consent: { ...h.consent(), extra: 1 } }))).json.code, 'unknown_field');
    assert.equal((await post(body({ visibility: 'private' }))).json.code, 'bad_visibility');
    assert.equal((await post(body({ title: '   ' }))).json.code, 'consent_required');
    assert.equal(h.db.prepare('SELECT COUNT(*) n FROM clips').get()!.n, 0, 'nothing was created');
    assert.equal((await h.call('POST', '/v1/clips', { body: body({}) })).status, 401);
  } finally { await h.close(); }
});

test('caps: size, duration, content type, non-mp4 and oversize body', async () => {
  const h = await harness({ COMMUNITY_MAX_CLIP_MB: '1', COMMUNITY_MAX_CLIP_SECONDS: '30' });
  try {
    const { token } = await h.signIn('a');
    assert.equal((await h.publish(token, { sizeBytes: 2 * 1048576 })).res.json.code, 'clip_too_large');
    const long = await h.publish(token, {}, mp4(45));
    assert.equal(long.res.json.code, 'clip_too_long');
    assert.equal(h.db.prepare(`SELECT upload_state s FROM clips WHERE id=?`).get(long.id)!.s, 'deleted');
    const junk = await h.publish(token, {}, Buffer.from('not a video at all, definitely'));
    assert.equal(junk.res.json.code, 'bad_media');
    const created = await h.call('POST', '/v1/clips', { token, body: { clipId: 'l', title: 'T', visibility: 'public', consent: h.consent(), sizeBytes: 100 } });
    const url = created.json.upload.url;
    assert.equal((await fetch(url, { method: 'PUT', headers: { 'content-type': 'text/html' }, body: Buffer.alloc(50) })).status, 415);
    assert.equal((await fetch(url, { method: 'PUT', headers: { 'content-type': 'video/mp4' }, body: Buffer.alloc(500) })).status, 413);
    assert.equal(h.storage.exists(h.db.prepare('SELECT storage_key k FROM clips WHERE id=?').get(created.json.clip.id)!.k as string), false);
    const tampered = url.replace(/sig=.{6}/, 'sig=AAAAAA');
    assert.equal((await fetch(tampered, { method: 'PUT', headers: { 'content-type': 'video/mp4' }, body: Buffer.alloc(50) })).status, 403);
  } finally { await h.close(); }
});

test('signed upload URL expires', async () => {
  const h = await harness();
  try {
    const { token } = await h.signIn('a');
    const c = await h.call('POST', '/v1/clips', { token, body: { clipId: 'l', title: 'T', visibility: 'public', consent: h.consent(), sizeBytes: mp4(5).length } });
    h.clock.t += h.config.signedUrlTtlMs + 1;
    assert.equal((await fetch(c.json.upload.url, { method: 'PUT', headers: { 'content-type': 'video/mp4' }, body: mp4(5) })).status, 403);
  } finally { await h.close(); }
});

test('per-user quota (bytes and count) and per-user isolation', async () => {
  const h = await harness({ COMMUNITY_QUOTA_MB: '1', COMMUNITY_QUOTA_CLIPS: '2' });
  try {
    const a = await h.signIn('a'); const b = await h.signIn('b');
    const big = mp4(5, 600 * 1024);
    const first = await h.publish(a.token, {}, big);
    assert.equal(first.res.status, 200);
    const second = await h.publish(a.token, {}, big);
    assert.equal(second.res.json.code, 'quota_exceeded');
    assert.equal((await h.publish(b.token, {}, big)).res.status, 200, 'another user has their own quota');
    await h.call('DELETE', `/v1/clips/${first.id}`, { token: a.token });
    assert.equal((await h.publish(a.token, {}, big)).res.status, 200, 'deleting frees quota');
    const small = mp4(5);
    assert.equal((await h.publish(a.token, {}, big)).res.json.code, 'quota_exceeded', 'bytes quota hit again');
    const c = await h.signIn('c');
    await h.publish(c.token, {}, small); await h.publish(c.token, {}, small);
    assert.equal((await h.publish(c.token, {}, small)).res.json.code, 'quota_exceeded', 'clip-count quota');
    assert.equal((await h.call('GET', '/v1/me/clips', { token: c.token })).json.usage.n, 2);
  } finally { await h.close(); }
});

test('unpublish makes the clip private and live links die; unlisted is never listed', async () => {
  const h = await harness();
  try {
    const { token } = await h.signIn('a');
    const { id } = await h.publish(token);
    const pageUrl = (await h.call('GET', `/c/${id}`)).text;
    const media = /src="([^"]+)"/.exec(pageUrl)![1].replace(/&amp;/g, '&');
    assert.equal((await fetch(media)).status, 200);
    const patch = await h.call('PATCH', `/v1/clips/${id}`, { token, body: { visibility: 'private' } });
    assert.equal(patch.json.visibility, 'private');
    assert.equal((await h.call('GET', `/c/${id}`)).status, 404, 'private clips are unreachable by URL');
    assert.equal((await h.call('GET', `/v1/clips/${id}`)).status, 404);
    assert.equal((await fetch(media)).status, 404, 'a previously signed media URL stops working');
    assert.equal((await h.call('GET', '/v1/feed')).json.clips.length, 0);
    const owner = await h.call('GET', `/v1/clips/${id}`, { token });
    assert.equal(owner.status, 200);
    assert.equal((await fetch(owner.json.mediaUrl)).status, 200, 'the owner can still preview their private copy');
    await h.call('PATCH', `/v1/clips/${id}`, { token, body: { visibility: 'unlisted', title: 'Renamed' } });
    assert.equal((await h.call('GET', `/c/${id}`)).status, 200, 'unlisted is reachable by link');
    assert.equal((await h.call('GET', '/v1/feed')).json.clips.length, 0, 'but never listed');
    assert.equal((await h.call('PATCH', `/v1/clips/${id}`, { token, body: { visibility: 'bogus' } })).json.code, 'bad_visibility');
    const b = await h.signIn('b');
    assert.equal((await h.call('PATCH', `/v1/clips/${id}`, { token: b.token, body: { title: 'Mine' } })).status, 404);
    assert.equal((await h.call('DELETE', `/v1/clips/${id}`, { token: b.token })).status, 404);
  } finally { await h.close(); }
});

test('delete purges the stored copy immediately and the public link dies', async () => {
  const h = await harness();
  try {
    const { token } = await h.signIn('a');
    const { id } = await h.publish(token);
    const key = h.db.prepare('SELECT storage_key k FROM clips WHERE id=?').get(id)!.k as string;
    assert.ok(fs.existsSync(h.storage.path(key)));
    assert.equal((await h.call('DELETE', `/v1/clips/${id}`, { token })).status, 200);
    assert.equal(fs.existsSync(h.storage.path(key)), false, 'file is gone from disk');
    assert.equal((await h.call('GET', `/c/${id}`)).status, 404);
    assert.equal((await h.call('GET', `/v1/clips/${id}`, { token })).status, 404);
    const row = h.db.prepare('SELECT * FROM clips WHERE id=?').get(id) as any;
    assert.equal(row.storage_key, null);
    assert.equal(row.title, '');
    assert.deepEqual((await h.call('GET', '/v1/me/clips', { token })).json.clips, []);
  } finally { await h.close(); }
});

test('uploads never completed within 24 h are swept and their bytes removed', async () => {
  const h = await harness();
  try {
    const { token } = await h.signIn('a');
    const c = await h.call('POST', '/v1/clips', { token, body: { clipId: 'l', title: 'T', visibility: 'public', consent: h.consent(), sizeBytes: mp4(5).length } });
    await fetch(c.json.upload.url, { method: 'PUT', headers: { 'content-type': 'video/mp4' }, body: mp4(5) });
    const key = h.db.prepare('SELECT storage_key k FROM clips WHERE id=?').get(c.json.clip.id)!.k as string;
    h.clock.t += 23 * 3_600_000;
    assert.equal(h.app.sweep().purged, 0);
    h.clock.t += 2 * 3_600_000;
    assert.equal(h.app.sweep().purged, 1);
    assert.equal(h.storage.exists(key), false);
  } finally { await h.close(); }
});

test('delete account: hidden at once, recoverable for 30 days by signing in, then everything is erased', async () => {
  const h = await harness();
  try {
    const a = await h.signIn('a', 'Alice', 'a@example.com');
    const one = await h.publish(a.token); const two = await h.publish(a.token, { title: 'Two' });
    const keys = [one.id, two.id].map((i) => h.db.prepare('SELECT storage_key k FROM clips WHERE id=?').get(i)!.k as string);
    const pending = await h.call('POST', '/v1/clips', { token: a.token, body: { clipId: 'p', title: 'P', visibility: 'public', consent: h.consent(), sizeBytes: 10 } });
    assert.equal(pending.status, 201);
    const del = await h.call('DELETE', '/v1/me', { token: a.token });
    assert.equal(del.status, 200);
    assert.equal(del.json.graceDays, 30);
    assert.equal(del.json.deleteAfter, h.clock.t + 30 * 86_400_000);
    // Gone from view immediately, session dead, but the data is still recoverable during the grace period.
    assert.equal((await h.call('GET', '/v1/me', { token: a.token })).status, 401);
    assert.equal((await h.call('GET', `/c/${one.id}`)).status, 404);
    assert.equal((await h.call('GET', '/v1/feed')).json.clips.length, 0);
    for (const k of keys) assert.equal(h.storage.exists(k), true);
    h.clock.t += 10 * 86_400_000;
    assert.equal(h.app.sweep().deleted, 0, 'not yet');
    // Signing in again inside the grace period cancels the deletion.
    const back = await h.signIn('a', 'Alice');
    assert.equal((await h.call('GET', '/v1/me', { token: back.token })).json.deletionScheduledFor, undefined);
    assert.equal((await h.call('GET', `/c/${one.id}`)).status, 200);
    // Delete again and let the grace period pass.
    await h.call('DELETE', '/v1/me', { token: back.token });
    h.clock.t += 31 * 86_400_000;
    assert.equal(h.app.sweep().deleted, 1);
    for (const k of keys) assert.equal(h.storage.exists(k), false);
    const acct = h.db.prepare('SELECT * FROM accounts WHERE id=?').get(a.id) as any;
    assert.equal(acct.status, 'deleted');
    assert.equal(acct.email, null); assert.equal(acct.subject, null); assert.equal(acct.display_name, null);
    assert.equal(h.db.prepare('SELECT COUNT(*) n FROM clips WHERE storage_key IS NOT NULL').get()!.n, 0);
    assert.equal(h.db.prepare('SELECT COUNT(*) n FROM sessions').get()!.n, 0);
    assert.equal(h.db.prepare('SELECT COUNT(*) n FROM consents').get()!.n, 0);
    // The name is released and the same identity can start fresh.
    const again = await h.signIn('a', 'Alice');
    assert.equal((await h.call('GET', '/v1/me', { token: again.token })).json.displayName, 'Alice');
    assert.equal(fs.readdirSync(`${h.dir}/objects`).length, 0);
  } finally { await h.close(); }
});

test('Idempotency-Key returns the same pending clip instead of creating a duplicate', async () => {
  const h = await harness();
  try {
    const { token } = await h.signIn('a');
    const body = { clipId: 'l', title: 'T', visibility: 'public', consent: h.consent(), sizeBytes: 100 };
    const a = await h.call('POST', '/v1/clips', { token, body, headers: { 'idempotency-key': 'k1' } });
    const b = await h.call('POST', '/v1/clips', { token, body, headers: { 'idempotency-key': 'k1' } });
    assert.equal(a.json.clip.id, b.json.clip.id);
    assert.equal(h.db.prepare('SELECT COUNT(*) n FROM clips').get()!.n, 1);
  } finally { await h.close(); }
});

test('report: needs sign-in, validates, dedupes; 3 distinct reporters auto-limit the clip', async () => {
  const h = await harness();
  try {
    const owner = await h.signIn('o', 'Owner');
    const { id } = await h.publish(owner.token);
    const r = [await h.signIn('r1'), await h.signIn('r2'), await h.signIn('r3')];
    const rep = (token: string, over: Record<string, unknown> = {}) => h.call('POST', '/v1/reports', { token, body: { targetType: 'clip', targetId: id, reason: 'spam', ...over } });
    assert.equal((await h.call('POST', '/v1/reports', { body: { targetType: 'clip', targetId: id, reason: 'spam' } })).status, 401);
    assert.equal((await rep(r[0].token, { reason: 'bogus' })).json.code, 'bad_reason');
    assert.equal((await rep(owner.token)).json.code, 'bad_target');
    assert.equal((await rep(r[0].token)).status, 201);
    assert.equal((await rep(r[0].token)).status, 201);
    assert.equal(h.db.prepare('SELECT COUNT(*) n FROM reports').get()!.n, 1, 'same reporter counts once');
    await rep(r[1].token);
    assert.equal((await h.call('GET', `/c/${id}`)).status, 200, 'two reports do not limit');
    await rep(r[2].token);
    assert.equal((await h.call('GET', `/c/${id}`)).status, 404, 'limited clips leave pages and feeds');
    assert.equal((await h.call('GET', '/v1/feed')).json.clips.length, 0);
    const mine = await h.call('GET', '/v1/me/clips', { token: owner.token });
    assert.equal(mine.json.clips[0].moderation, 'limited');
    assert.equal((await h.call('PATCH', `/v1/clips/${id}`, { token: owner.token, body: { visibility: 'unlisted' } })).json.code, 'moderated', 'owner cannot re-publish a limited clip');
    assert.equal((await h.call('PATCH', `/v1/clips/${id}`, { token: owner.token, body: { visibility: 'private' } })).status, 200, 'but can always unpublish it');
    assert.equal(h.db.prepare(`SELECT action FROM mod_actions WHERE target_id=?`).get(id)!.action, 'auto-limit');
  } finally { await h.close(); }
});

test('block hides each side from the other in feed, pages and API; unblock restores; self-block refused', async () => {
  const h = await harness();
  try {
    const a = await h.signIn('a', 'Alice'); const b = await h.signIn('b', 'Bobby');
    const clip = await h.publish(a.token);
    assert.equal((await h.call('GET', `/v1/clips/${clip.id}`, { token: b.token })).status, 200);
    assert.equal((await h.call('PUT', `/v1/blocks/${b.id}`, { token: b.token })).json.code, 'bad_target');
    assert.equal((await h.call('PUT', `/v1/blocks/${a.id}`, { token: b.token })).status, 200);
    assert.equal((await h.call('GET', `/v1/clips/${clip.id}`, { token: b.token })).status, 404);
    assert.equal((await h.call('GET', '/v1/feed', { token: b.token })).json.clips.length, 0);
    assert.equal((await h.call('GET', '/v1/feed', { token: a.token })).json.clips.length, 1, 'the blocked owner still sees their own clip');
    const bClip = await h.publish(b.token, { title: 'B clip' });
    assert.equal((await h.call('GET', `/v1/clips/${bClip.id}`, { token: a.token })).status, 404, 'symmetric visibility');
    assert.equal((await h.call('GET', '/v1/feed')).json.clips.length, 2, 'signed-out feed unaffected');
    assert.equal((await h.call('GET', '/v1/blocks', { token: b.token })).json.blocked[0].id, a.id);
    await h.call('DELETE', `/v1/blocks/${a.id}`, { token: b.token });
    assert.equal((await h.call('GET', `/v1/clips/${clip.id}`, { token: b.token })).status, 200);
  } finally { await h.close(); }
});

test('admin takedown: staff-only, purges stored copy, shows reason to the owner, audit-logged; suspend hides everything', async () => {
  const h = await harness({ COMMUNITY_ADMINS: 'fake:boss' });
  try {
    const boss = await h.signIn('boss', 'Boss'); const u = await h.signIn('u', 'Userr'); const v = await h.signIn('v', 'Viewer');
    const clip = await h.publish(u.token);
    const key = h.db.prepare('SELECT storage_key k FROM clips WHERE id=?').get(clip.id)!.k as string;
    assert.equal((await h.call('POST', `/v1/admin/clips/${clip.id}/remove`, { token: v.token, body: { reason: 'x' } })).status, 403);
    assert.equal((await h.call('GET', '/v1/admin/reports', { token: u.token })).status, 403);
    await h.call('POST', '/v1/reports', { token: v.token, body: { targetType: 'clip', targetId: clip.id, reason: 'copyright', note: 'mine' } });
    assert.equal((await h.call('GET', '/v1/admin/reports', { token: boss.token })).json.reports.length, 1);
    const rm = await h.call('POST', `/v1/admin/clips/${clip.id}/remove`, { token: boss.token, body: { reason: 'Copyright notice' } });
    assert.equal(rm.status, 200);
    assert.equal(h.storage.exists(key), false, 'takedown purges the stored copy');
    assert.equal((await h.call('GET', `/c/${clip.id}`)).status, 404);
    const mine = (await h.call('GET', '/v1/me/clips', { token: u.token })).json.clips[0];
    assert.equal(mine.moderation, 'removed'); assert.equal(mine.moderationReason, 'Copyright notice'); assert.equal(mine.mediaUrl, undefined);
    assert.equal((await h.call('PATCH', `/v1/clips/${clip.id}`, { token: u.token, body: { visibility: 'public' } })).status, 404);
    const rep = (await h.call('GET', '/v1/admin/reports', { token: boss.token })).json.reports[0];
    assert.equal((await h.call('POST', `/v1/admin/reports/${rep.id}/resolve`, { token: boss.token, body: { state: 'actioned' } })).status, 200);
    assert.equal(h.db.prepare(`SELECT action FROM mod_actions WHERE target_id=? AND actor_id IS NOT NULL`).get(clip.id)!.action, 'remove');
    // Suspension: sessions die, clips vanish, restore brings back.
    const second = await h.publish(u.token, { title: 'Second' });
    assert.equal((await h.call('POST', `/v1/admin/accounts/${boss.id}/suspend`, { token: boss.token, body: { reason: 'x' } })).status, 404, 'staff cannot suspend staff');
    assert.equal((await h.call('POST', `/v1/admin/accounts/${u.id}/suspend`, { token: boss.token, body: { reason: 'abuse' } })).status, 200);
    assert.equal((await h.call('GET', '/v1/me', { token: u.token })).status, 401);
    assert.equal((await h.call('GET', `/c/${second.id}`)).status, 404);
    assert.equal((await h.call('GET', '/v1/feed')).json.clips.length, 0);
    await assert.rejects(h.signIn('u'), /callback failed/, 'suspended accounts cannot sign in');
    await h.call('POST', `/v1/admin/accounts/${u.id}/restore`, { token: boss.token });
    assert.equal((await h.call('GET', `/c/${second.id}`)).status, 200);
    // Admin can approve a limited clip back.
    assert.equal((await h.call('POST', `/v1/admin/clips/${second.id}/approve`, { token: boss.token })).status, 404, 'only limited clips can be approved');
  } finally { await h.close(); }
});

test('object keys are validated and rate limits apply', async () => {
  const h = await harness();
  try {
    assert.throws(() => h.storage.path('../etc/passwd'));
    const { token } = await h.signIn('a');
    let limited = 0;
    for (let i = 0; i < 130; i++) if ((await h.call('GET', '/v1/me', { token })).status === 429) limited++;
    assert.ok(limited >= 9, 'per-account limit of 120/min kicks in');
    assert.equal((await h.call('GET', '/nope')).status, 404);
  } finally { await h.close(); }
});

test('Discord and Google providers build authorize URLs and map profiles (mocked fetch, no network)', async () => {
  const calls: string[] = [];
  const mock = (async (url: string) => {
    calls.push(String(url));
    if (/token/.test(String(url))) return new Response(JSON.stringify({ access_token: 't' }));
    if (/discord/.test(String(url))) return new Response(JSON.stringify({ id: '42', username: 'dd', global_name: 'Dee', email: 'd@x.io', verified: true }));
    return new Response(JSON.stringify({ sub: 'g1', name: 'Gee', email: 'g@x.io', email_verified: true }));
  }) as unknown as typeof fetch;
  const d = discordProvider('cid', 'sec', mock), g = googleProvider('gid', 'gsec', mock);
  assert.match(d.authorizeUrl({ state: 's', redirectUri: 'http://r/cb' }), /^https:\/\/discord\.com\/oauth2\/authorize\?client_id=cid.*state=s/);
  assert.match(g.authorizeUrl({ state: 's', redirectUri: 'http://r/cb' }), /^https:\/\/accounts\.google\.com\/o\/oauth2\/v2\/auth\?client_id=gid/);
  assert.deepEqual(await d.exchange({ code: 'c', redirectUri: 'http://r/cb' }), { subject: '42', email: 'd@x.io', name: 'Dee' });
  assert.deepEqual(await g.exchange({ code: 'c', redirectUri: 'http://r/cb' }), { subject: 'g1', email: 'g@x.io', name: 'Gee' });
  assert.equal(calls.length, 4);
});

test('unverified provider emails never reach the allow or admin list', async () => {
  const mock = (async (url: string) => {
    if (/token/.test(String(url))) return new Response(JSON.stringify({ access_token: 't' }));
    if (/discord/.test(String(url))) return new Response(JSON.stringify({ id: '7', username: 'mallory', email: 'owner@x.io', verified: false }));
    return new Response(JSON.stringify({ sub: 'g7', name: 'M', email: 'owner@x.io' })); // no email_verified claim
  }) as unknown as typeof fetch;
  assert.equal((await discordProvider('cid', 'sec', mock).exchange({ code: 'c', redirectUri: 'http://r/cb' })).email, undefined);
  assert.equal((await googleProvider('gid', 'gsec', mock).exchange({ code: 'c', redirectUri: 'http://r/cb' })).email, undefined);
});
