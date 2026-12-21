import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { COTD_RULES, REACTION_KINDS, REACTION_LABELS, REACTION_WEIGHTS, clipCounts, countsText, defaultShareTitle, leaderboardScore, rankClipLeaderboard, rankClipOfDay, type VoteInput } from '../src/shared/community';
import { openDb } from '../server/src/db';
import { harness, mp4, type Harness } from './helpers/community-server';

type User = { token: string; id: string };
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0, ...Array(64).fill(7), 0xff, 0xd9]);
const jpegHeaders = { 'content-type': 'image/jpeg' };

async function voter(h: Harness, name: string, days = 20): Promise<User> {
  const u = await h.signIn(name);
  h.age(u.id, days);
  return u;
}
const react = (h: Harness, u: User, clipId: string, kind: string) => h.call('PUT', `/v1/clips/${clipId}/reaction`, { token: u.token, body: { kind } });

test('reactions: HYPE | GG | L, uppercase labels, weights make L negative', () => {
  assert.deepEqual([...REACTION_KINDS], ['hype', 'gg', 'l']);
  assert.deepEqual(REACTION_KINDS.map((k) => REACTION_LABELS[k]), ['HYPE', 'GG', 'L']);
  assert.ok(REACTION_WEIGHTS.hype > 0 && REACTION_WEIGHTS.gg > 0 && REACTION_WEIGHTS.l < 0);
  assert.equal(REACTION_WEIGHTS.hype + REACTION_WEIGHTS.l, 0, 'one L cancels one HYPE');
});

test('counts and default titles: hero + Finals + Assists, plural aware, explicit numbers win', () => {
  const ev = (...t: string[]) => t.map((type) => ({ type }));
  assert.deepEqual(clipCounts({ events: ev('kill', 'assist', 'assist', 'death') }), { finals: 1, assists: 2 });
  assert.deepEqual(clipCounts({ events: ev('kill', 'kill'), finals: 1, assists: 4 }), { finals: 1, assists: 4 });
  assert.deepEqual(clipCounts({}), { finals: 0, assists: 0 });
  assert.equal(countsText(1, 4), '1 Final · 4 Assists');
  assert.equal(countsText(2, 0), '2 Finals');
  assert.equal(countsText(0, 1), '1 Assist');
  assert.equal(countsText(undefined, undefined), '');
  assert.equal(defaultShareTitle({ hero: 'Deadpool', events: ev('kill', 'assist', 'assist') }), 'Deadpool · 1 Final · 2 Assists');
  assert.equal(defaultShareTitle({ events: ev('kill', 'kill', 'kill') }), '3 Finals');
  assert.equal(defaultShareTitle({ events: [] }), 'Highlight');
  assert.equal(defaultShareTitle({ hero: 'Storm', events: ev('kill'), userDetails: { title: '  My best round  ' } }), 'My best round');
});

test('ranking math: reactions move community Clip of the Day and leaderboards, L subtracts', () => {
  const voteAt = (voterId: string, clipId: string): VoteInput => ({ voterId, clipId, at: 1000, watchedSeconds: 8, voterAccountCreatedAt: 1000 - 30 * 86_400_000, voterPublishedClips: 0 });
  const clips = ['a', 'b'].map((id) => ({ id, ownerId: 'o' + id, publishedAt: id === 'a' ? 1 : 2, visibility: 'public' as const, moderation: 'approved' as const }));
  const votes = ['v1', 'v2', 'v3'].flatMap((v) => [voteAt(v, 'a'), voteAt(v, 'b')]);
  assert.equal(rankClipOfDay(clips, votes, 0, COTD_RULES)?.clipId, 'a', 'tie: earlier publish wins');
  const swung = rankClipOfDay(clips, votes, 0, COTD_RULES, new Map([['a', REACTION_WEIGHTS.l * 2], ['b', REACTION_WEIGHTS.hype]]));
  assert.equal(swung?.clipId, 'b');
  assert.equal(swung?.score, 3 + REACTION_WEIGHTS.hype);
  const rows = [{ clipId: 'x', votes: 2, uniqueViews: 9, reactionNet: -1.5 }, { clipId: 'y', votes: 1, uniqueViews: 1, reactionNet: 0.5 }];
  assert.deepEqual(rankClipLeaderboard(rows, 'votes').map((r) => r.clipId), ['y', 'x']);
  assert.deepEqual(rankClipLeaderboard(rows, 'views').map((r) => r.clipId), ['x', 'y'], 'views ignore reactions');
  assert.equal(leaderboardScore(rows[0], 'votes'), 0.5);
});

test('server: Top this week and leaderboards count HYPE/GG up and L down; self-reactions and clean-up of old values', async () => {
  const h = await harness({ COMMUNITY_UPLOADS_PER_DAY: '100' });
  try {
    const a = await h.signIn('alice');
    const v1 = await voter(h, 'vee1'); const v2 = await voter(h, 'vee2'); const v3 = await voter(h, 'vee3');
    const mk = async (title: string) => { h.clock.t += 1000; return (await h.publish(a.token, { title, clipId: title }, mp4(10))).id; };
    const hyped = await mk('hyped'), mixed = await mk('mixed'), booed = await mk('booed'), plain = await mk('plain');
    // Three votes a day per voter: v1 votes three clips, v2 votes the fourth.
    for (const [u, id] of [[v1, hyped], [v1, mixed], [v1, booed], [v2, plain]] as const) {
      await h.call('POST', `/v1/clips/${id}/view`, { token: u.token, body: { watchedSeconds: 8 } });
      assert.equal((await h.call('POST', `/v1/clips/${id}/vote`, { token: u.token, body: {} })).status, 201);
    }
    for (const u of [v1, v2, v3]) assert.equal((await react(h, u, hyped, 'hype')).status, 200);
    assert.equal((await react(h, v2, mixed, 'hype')).status, 200);
    assert.equal((await react(h, v3, mixed, 'l')).status, 200);
    assert.equal((await react(h, v2, booed, 'l')).status, 200);
    assert.equal((await react(h, v3, booed, 'l')).status, 200);
    assert.equal((await react(h, a, plain, 'hype')).status, 200, 'owners can react, it just never counts');
    // clean is retired
    assert.equal((await react(h, v2, plain, 'clean')).status, 400);
    const top = (await h.call('GET', '/v1/feed?sort=top_week', { token: v1.token })).json.clips.map((c: any) => c.title);
    // hyped: 1 + 1.5, plain: 1 (own hype ignored), mixed: 1 + 0.5 - 0.5, booed: 1 - 1 = 0 -> dropped
    assert.deepEqual(top, ['hyped', 'plain', 'mixed']);
    const board = (await h.call('GET', '/v1/leaderboards/clips?scope=week&by=votes', { token: v1.token })).json;
    assert.deepEqual(Object.fromEntries(board.rows.map((r: any) => [r.clip.title, r.score])), { hyped: 2.5, plain: 1, mixed: 1 });
    assert.equal(board.rows[0].clip.title, 'hyped');
    // one reaction per account: choosing another replaces it, and the L is gone
    assert.equal((await react(h, v3, mixed, 'gg')).json.stats.reactions.l, 0);
    assert.deepEqual((await h.call('GET', `/v1/clips/${mixed}`, { token: v3.token })).json.stats.reactions, { hype: 1, gg: 1, l: 0 });
  } finally { await h.close(); }
});

test('migration 3: existing "clean" reactions become GG, likes and assists are added, data is kept', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mig3-'));
  try {
    const file = path.join(dir, 'c.sqlite');
    let db = openDb(file);
    db.exec(`INSERT INTO accounts (id, provider, subject, display_name, display_name_ci, created_at) VALUES ('u1','fake','1','Ann','ann',1),('u2','fake','2','Bob','bob',1);
      INSERT INTO clips (id, owner_id, local_clip_id, title, size_bytes, visibility, moderation, upload_state, created_at) VALUES ('c1','u1','l1','Old title',10,'public','approved','ready',1);
      INSERT INTO reactions VALUES ('c1','u1','clean',1),('c1','u2','hype',1);`);
    // Roll the file back to the schema-2 shape (what Aurora has today).
    db.exec('DROP TABLE likes; ALTER TABLE clips DROP COLUMN assists; PRAGMA user_version = 2');
    db.close();
    db = openDb(file);
    assert.equal((db.prepare('PRAGMA user_version').get() as any).user_version, 3);
    assert.deepEqual(db.prepare('SELECT account_id id, kind FROM reactions ORDER BY id').all().map((r: any) => [r.id, r.kind]), [['u1', 'gg'], ['u2', 'hype']]);
    assert.equal((db.prepare('SELECT title, assists FROM clips').get() as any).title, 'Old title');
    db.exec(`INSERT INTO likes VALUES ('c1','u2',1)`);
    db.close();
    const again = new DatabaseSync(file);
    assert.equal((again.prepare('SELECT COUNT(*) n FROM likes').get() as any).n, 1);
    again.close();
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('clips: assists accepted and validated, shown beside finals, title editable by the sharer only', async () => {
  const h = await harness();
  try {
    const a = await h.signIn('alice'); const b = await h.signIn('bob');
    const bad = await h.publish(a.token, { assists: 100 });
    assert.equal(bad.res.status, 400); assert.equal(bad.res.json.code, 'bad_assists');
    assert.equal((await h.publish(a.token, { assists: 1.5 })).res.status, 400);
    const ok = await h.publish(a.token, { title: 'Deadpool · 1 Final · 4 Assists', hero: 'Deadpool', finals: 1, assists: 4 });
    assert.equal(ok.res.status, 200);
    const view = (await h.call('GET', `/v1/clips/${ok.id}`, { token: b.token })).json;
    assert.deepEqual([view.title, view.hero, view.finals, view.assists], ['Deadpool · 1 Final · 4 Assists', 'Deadpool', 1, 4]);
    const old = await h.publish(a.token, { clipId: 'no-assists', finals: 2 });
    assert.equal((await h.call('GET', `/v1/clips/${old.id}`, { token: b.token })).json.assists, undefined, 'clips from before v2 simply have no assists');
    assert.equal((await h.call('PATCH', `/v1/clips/${ok.id}`, { token: b.token, body: { title: 'mine now' } })).status, 404);
    const renamed = await h.call('PATCH', `/v1/clips/${ok.id}`, { token: a.token, body: { title: ' Deadpool · clutch ' } });
    assert.equal(renamed.json.title, 'Deadpool · clutch');
    assert.equal((await h.call('PATCH', `/v1/clips/${ok.id}`, { token: a.token, body: { title: '' } })).status, 400);
  } finally { await h.close(); }
});

test('thumbnails: the sharer uploads the clip cover; works without ffmpeg; validated; replaced; removed with the clip', async () => {
  const h = await harness({}, { thumbnailer: null });
  try {
    const a = await h.signIn('alice'); const b = await h.signIn('bob');
    const video = mp4(10);
    const created = await h.call('POST', '/v1/clips', { token: a.token, body: { clipId: 'l1', title: 'T', visibility: 'public', consent: h.consent(), sizeBytes: video.length } });
    const id = created.json.clip.id;
    assert.equal(created.json.clip.hasThumb, false);
    const put = (token: string, body: Buffer, headers = jpegHeaders) => h.call('PUT', `/v1/clips/${id}/thumb`, { token, body, headers });
    // Validation and ownership
    assert.equal((await put(b.token, JPEG)).status, 404);
    assert.equal((await h.call('PUT', `/v1/clips/${id}/thumb`, { body: JPEG, headers: jpegHeaders })).status, 401);
    assert.equal((await put(a.token, JPEG, { 'content-type': 'image/png' })).status, 415);
    assert.equal((await put(a.token, Buffer.from('<svg onload=alert(1)>'))).json.code, 'bad_thumb');
    assert.equal((await put(a.token, Buffer.alloc(1_000_001, 0xff))).status, 413);
    // Upload while the video is still pending, then finish: the cover survives, ffmpeg is never needed.
    const first = await put(a.token, JPEG);
    assert.equal(first.status, 200); assert.equal(first.json.hasThumb, true);
    await fetch(created.json.upload.url, { method: 'PUT', headers: { 'content-type': 'video/mp4' }, body: video });
    const done = await h.call('POST', `/v1/clips/${id}/complete`, { token: a.token });
    assert.equal(done.status, 200); assert.equal(done.json.clip.hasThumb, true);
    const img = await fetch((await h.call('GET', `/v1/clips/${id}`, { token: b.token })).json.thumbUrl);
    assert.equal(img.status, 200); assert.equal(img.headers.get('content-type'), 'image/jpeg');
    assert.deepEqual(Buffer.from(await img.arrayBuffer()), JPEG);
    // Same auth as the video: a tampered signature or an unpublished clip gets nothing.
    const view = (await h.call('GET', `/v1/clips/${id}`, { token: b.token })).json;
    assert.equal((await fetch(view.thumbUrl.replace(/sig=[^&]+/, 'sig=x'))).status, 404);
    // Replace: the old file is deleted.
    const old = h.db.prepare('SELECT thumb_key k FROM clips WHERE id=?').get(id) as { k: string };
    const bigger = Buffer.concat([JPEG, Buffer.alloc(10, 1)]);
    assert.equal((await put(a.token, bigger)).status, 200);
    assert.equal(h.storage.hasThumb(old.k), false);
    const now = h.db.prepare('SELECT thumb_key k FROM clips WHERE id=?').get(id) as { k: string };
    assert.deepEqual(h.storage.readThumb(now.k), bigger);
    await h.call('PATCH', `/v1/clips/${id}`, { token: a.token, body: { visibility: 'private' } });
    assert.equal((await fetch(view.thumbUrl)).status, 404);
    assert.equal((await h.call('DELETE', `/v1/clips/${id}`, { token: a.token })).status, 200);
    assert.equal(h.storage.hasThumb(now.k), false, 'deleting the clip deletes its thumbnail');
    assert.equal((await put(a.token, JPEG)).status, 404);
  } finally { await h.close(); }
});

test('likes: one per account, idempotent, counted, viewer flag, private clips refused, removed with the clip', async () => {
  const h = await harness();
  try {
    const a = await h.signIn('alice'); const b = await h.signIn('bob'); const c = await h.signIn('cara');
    const { id } = await h.publish(a.token);
    const like = (u: User) => h.call('PUT', `/v1/clips/${id}/like`, { token: u.token, body: {} });
    assert.equal((await like(b)).json.stats.likes, 1);
    assert.equal((await like(b)).json.stats.likes, 1, 'liking twice is still one like');
    assert.equal((await like(c)).json.stats.likes, 2);
    assert.equal((await like(a)).json.stats.likes, 3, 'you can like your own clip');
    const seen = (await h.call('GET', `/v1/clips/${id}`, { token: b.token })).json.stats;
    assert.deepEqual([seen.likes, seen.viewer.liked], [3, true]);
    assert.equal((await h.call('DELETE', `/v1/clips/${id}/like`, { token: b.token })).json.stats.viewer.liked, false);
    assert.equal((await h.call('DELETE', `/v1/clips/${id}/like`, { token: b.token })).json.stats.likes, 2);
    assert.equal((await h.call('PUT', `/v1/clips/${id}/like`, { body: {} })).status, 401);
    await h.call('PATCH', `/v1/clips/${id}`, { token: a.token, body: { visibility: 'private' } });
    assert.equal((await like(b)).status, 404);
    await h.call('PATCH', `/v1/clips/${id}`, { token: a.token, body: { visibility: 'public' } });
    await h.call('DELETE', `/v1/clips/${id}`, { token: a.token });
    assert.equal((h.db.prepare('SELECT COUNT(*) n FROM likes').get() as any).n, 0);
    let limited = 0;
    const second = await h.publish(a.token, { clipId: 'two' });
    for (let i = 0; i < 70; i++) if ((await h.call(i % 2 ? 'DELETE' : 'PUT', `/v1/clips/${second.id}/like`, { token: c.token, body: {} })).status === 429) limited++;
    assert.ok(limited >= 5, '60 likes/min');
  } finally { await h.close(); }
});

test('feed v2 regression: Beta 5 finals/assists mapping, server page counts, and thumbnail concurrency', async () => {
  // Beta 5 sidecar shape (PR #79): explicit finals/assists and unconfirmed assists both map consistently.
  assert.deepEqual(clipCounts({
    finals: 1,
    assists: 2,
    events: [{ type: 'kill' }, { type: 'assist' }, { type: 'assist', unconfirmed: true }] as any,
  }), { finals: 1, assists: 2 });
  assert.equal(defaultShareTitle({ hero: 'Deadpool', finals: 0, assists: 2, events: [{ type: 'assist' }, { type: 'assist' }] }), 'Deadpool · 2 Assists');

  // Concurrent cover upload wins over server thumbnail generation.
  let releaseThumb!: (ok: boolean) => void;
  const h = await harness({}, { thumbnailer: () => new Promise<boolean>((r) => { releaseThumb = r; }) });
  try {
    const a = await h.signIn('alice');
    const video = mp4(10);
    const created = await h.call('POST', '/v1/clips', { token: a.token, body: { clipId: 'race', title: 'Assist play', hero: 'Luna Snow', finals: 0, assists: 2, visibility: 'public', consent: h.consent(), sizeBytes: video.length } });
    const id = created.json.clip.id;
    await fetch(created.json.upload.url, { method: 'PUT', headers: { 'content-type': 'video/mp4' }, body: video });
    const completing = h.call('POST', `/v1/clips/${id}/complete`, { token: a.token });
    while (!releaseThumb) await new Promise((r) => setTimeout(r, 5));
    const put = await h.call('PUT', `/v1/clips/${id}/thumb`, { token: a.token, body: JPEG, headers: jpegHeaders });
    assert.equal(put.status, 200);
    const uploadedKey = (h.db.prepare('SELECT thumb_key k FROM clips WHERE id=?').get(id) as { k: string }).k;
    releaseThumb(true);
    await completing;
    assert.equal((h.db.prepare('SELECT thumb_key k FROM clips WHERE id=?').get(id) as { k: string }).k, uploadedKey, 'server fallback never overwrites an uploaded cover');
    const page = await h.call('GET', `/c/${id}`);
    assert.match(page.text, /2 assists/);
    assert.ok(!page.text.includes('0 finals'));
  } finally { await h.close(); }
});
