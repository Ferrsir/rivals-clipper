import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { harness, mp4, type Harness } from './helpers/community-server';

const DAY = 86_400_000;
type User = { token: string; id: string };

async function watch(h: Harness, u: User, clipId: string, seconds = 6) {
  return h.call('POST', `/v1/clips/${clipId}/view`, { token: u.token, body: { watchedSeconds: seconds } });
}
/** A voter old enough for full vote weight. */
async function voter(h: Harness, name: string, days = 20): Promise<User> {
  const u = await h.signIn(name);
  h.age(u.id, days);
  return u;
}

test('feed: newest / top day / top week, hero filter, cursor paging, thumbnails and card fields', async () => {
  const h = await harness({ COMMUNITY_UPLOADS_PER_DAY: '100' });
  try {
    const a = await h.signIn('alice'); const v1 = await voter(h, 'vee1'); const v2 = await voter(h, 'vee2');
    const ids: string[] = [];
    for (let i = 0; i < 25; i++) {
      h.clock.t += 1000;
      const hero = i % 5 === 0 ? 'Hela' : 'Storm';
      const r = await h.publish(a.token, { title: `Clip ${i}`, hero, finals: i % 6 }, mp4(10));
      assert.equal(r.res.status, 200, JSON.stringify(r.res.json));
      ids.push(r.id);
    }
    // Newest first, 20 per page, then the rest, no duplicates.
    const p1 = await h.call('GET', '/v1/feed');
    assert.equal(p1.json.clips.length, 20);
    assert.equal(p1.json.clips[0].title, 'Clip 24');
    assert.ok(p1.json.nextCursor);
    const p2 = await h.call('GET', `/v1/feed?cursor=${encodeURIComponent(p1.json.nextCursor)}`);
    assert.equal(p2.json.clips.length, 5);
    assert.equal(p2.json.nextCursor, undefined);
    assert.equal(new Set([...p1.json.clips, ...p2.json.clips].map((c: any) => c.id)).size, 25);
    // Card fields: thumbnail (server-made), title, hero, finals, uploader, stats.
    const card = p1.json.clips.find((c: any) => c.title === 'Clip 23');
    assert.equal(card.owner.displayName, 'alice'); assert.equal(card.hero, 'Storm'); assert.equal(card.finals, 5);
    assert.deepEqual(card.stats, { views: 0, votes: 0, comments: 0, reactions: { hype: 0, gg: 0, l: 0 }, likes: 0 });
    const th = await fetch(card.thumbUrl);
    assert.equal(th.status, 200); assert.equal(th.headers.get('content-type'), 'image/jpeg');
    // Hero filter (case-insensitive), cursor paging within it.
    const hela = await h.call('GET', '/v1/feed?hero=hela&limit=3');
    assert.equal(hela.json.clips.length, 3); assert.ok(hela.json.clips.every((c: any) => c.hero === 'Hela')); assert.ok(hela.json.nextCursor);
    assert.equal((await h.call('GET', '/v1/feed?hero=%3Cb%3E')).status, 400);
    assert.deepEqual((await h.call('GET', '/v1/heroes')).json.heroes, [{ hero: 'Storm', clips: 20 }, { hero: 'Hela', clips: 5 }]);
    assert.equal((await h.call('GET', '/v1/feed?sort=bogus')).status, 400);
    assert.equal((await h.call('GET', '/v1/feed?cursor=x.y')).status, 400);

    // Top lists need weighted votes; with none the lists are empty.
    assert.equal((await h.call('GET', '/v1/feed?sort=top_week')).json.clips.length, 0);
    for (const [clip, voters] of [[ids[3], [v1, v2]], [ids[7], [v1]], [ids[10], [v2]]] as const) {
      for (const v of voters) { await watch(h, v, clip); assert.equal((await h.call('POST', `/v1/clips/${clip}/vote`, { token: v.token, body: {} })).status, 201); }
    }
    const top = (await h.call('GET', '/v1/feed?sort=top_week')).json.clips.map((c: any) => c.title);
    assert.deepEqual(top.slice(0, 1), ['Clip 3']);
    assert.deepEqual(top.slice(1).sort(), ['Clip 10', 'Clip 7']);
    assert.equal((await h.call('GET', '/v1/feed?sort=top_day')).json.clips.length, 3);
    // Votes age out of "today" but stay in "this week".
    h.clock.t += 2 * DAY;
    assert.equal((await h.call('GET', '/v1/feed?sort=top_day')).json.clips.length, 0);
    assert.equal((await h.call('GET', '/v1/feed?sort=top_week')).json.clips.length, 3);
    h.clock.t += 6 * DAY;
    assert.equal((await h.call('GET', '/v1/feed?sort=top_week')).json.clips.length, 0);
    // Top paging uses an offset cursor.
    h.clock.t -= 6 * DAY;
    const t1 = await h.call('GET', '/v1/feed?sort=top_week&limit=2');
    assert.equal(t1.json.clips.length, 2); assert.equal(t1.json.nextCursor, 'o2');
    assert.equal((await h.call('GET', '/v1/feed?sort=top_week&limit=2&cursor=o2')).json.clips.length, 1);
  } finally { await h.close(); }
});

test('feed hides private, unlisted, limited, blocked and suspended-owner clips', async () => {
  const h = await harness();
  try {
    const a = await h.signIn('alice'); const b = await h.signIn('bob');
    const pub = await h.publish(a.token); const unl = await h.publish(a.token, { visibility: 'unlisted', title: 'U' });
    const bobs = await h.publish(b.token, { title: 'Bobs' });
    assert.deepEqual((await h.call('GET', '/v1/feed')).json.clips.map((c: any) => c.title).sort(), ['Bobs', 'Triple kill']);
    await h.call('PUT', `/v1/blocks/${b.id}`, { token: a.token });
    assert.deepEqual((await h.call('GET', '/v1/feed', { token: a.token })).json.clips.map((c: any) => c.title), ['Triple kill']);
    assert.deepEqual((await h.call('GET', '/v1/feed', { token: b.token })).json.clips.map((c: any) => c.title), ['Bobs']);
    assert.ok(unl.id && pub.id && bobs.id);
  } finally { await h.close(); }
});

test('thumbnails: generated on complete, served by signed URL, deleted with the clip; placeholder when ffmpeg fails', async () => {
  const h = await harness();
  const nf = await harness({}, { thumbnailer: async () => false });
  try {
    const a = await h.signIn('alice');
    const { id } = await h.publish(a.token);
    const row = h.db.prepare('SELECT thumb_key k FROM clips WHERE id=?').get(id)!;
    assert.ok(row.k && h.storage.hasThumb(row.k as string));
    const view = (await h.call('GET', `/v1/clips/${id}`)).json;
    const bad = view.thumbUrl.replace(/sig=[^&]+/, 'sig=nope');
    assert.equal((await fetch(bad)).status, 404);
    // Unpublish revokes the public thumbnail link like the video link.
    await h.call('PATCH', `/v1/clips/${id}`, { token: a.token, body: { visibility: 'private' } });
    assert.equal((await fetch(view.thumbUrl)).status, 404);
    await h.call('PATCH', `/v1/clips/${id}`, { token: a.token, body: { visibility: 'public' } });
    assert.equal((await fetch(view.thumbUrl)).status, 200);
    await h.call('DELETE', `/v1/clips/${id}`, { token: a.token });
    assert.equal(h.storage.hasThumb(row.k as string), false);
    assert.equal(fs.readdirSync(`${h.dir}/objects`).length, 0);

    const b = await nf.signIn('bob');
    const p = await nf.publish(b.token, { title: 'No <b>frame</b>' });
    assert.equal(p.res.status, 200, 'a missing thumbnail never blocks publishing');
    const t = await fetch((await nf.call('GET', `/v1/clips/${p.id}`)).json.thumbUrl);
    assert.equal(t.headers.get('content-type'), 'image/svg+xml');
    const svg = await t.text();
    assert.ok(svg.includes('No &lt;b&gt;frame&lt;/b&gt;') && !svg.includes('<b>'), 'placeholder text is escaped');
    assert.match(t.headers.get('content-security-policy')!, /sandbox/);
  } finally { await h.close(); await nf.close(); }
});

test('thumbnails: the real ffmpeg thumbnailer makes a JPEG from a real video (skipped without ffmpeg)', async (t) => {
  const { execFileSync } = await import('node:child_process');
  const os = await import('node:os'); const path = await import('node:path');
  const { ffmpegThumbnailer } = await import('../server/src/thumb');
  try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); } catch { return void t.skip('no ffmpeg'); }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'thumb-'));
  try {
    // The minimal Windows build omits MP4's default MPEG-4 encoder. Use the same
    // software H.264 path as Studio so this fixture also works without a GPU.
    const encoder = process.platform === 'win32' ? ['h264_mf', '-hw_encoding', '0'] : ['libx264'];
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=blue:s=640x360:d=2:r=30',
      '-c:v', ...encoder, '-pix_fmt', 'yuv420p', path.join(dir, 'v.mp4')]);
    assert.equal(await ffmpegThumbnailer('ffmpeg')(path.join(dir, 'v.mp4'), path.join(dir, 't.jpg'), 2000), true);
    const jpg = fs.readFileSync(path.join(dir, 't.jpg'));
    assert.equal(jpg[0], 0xff); assert.equal(jpg[1], 0xd8);
    assert.equal(await ffmpegThumbnailer('ffmpeg')(path.join(dir, 'missing.mp4'), path.join(dir, 'x.jpg'), 0), false);
    assert.equal(await ffmpegThumbnailer('definitely-not-ffmpeg')(path.join(dir, 'v.mp4'), path.join(dir, 'y.jpg'), 0), false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('views: deduped per account per day, owner excluded, anonymous page views per daily hash, bots ignored', async () => {
  const h = await harness();
  try {
    const a = await h.signIn('alice'); const b = await h.signIn('bob'); const c = await h.signIn('cara');
    const { id } = await h.publish(a.token);
    const stats = async () => (await h.call('GET', `/v1/clips/${id}`)).json.stats;
    assert.deepEqual((await watch(h, a, id)).json, { counted: false, reason: 'own_clip' });
    assert.equal((await watch(h, b, id, 2)).json.counted, true);
    assert.equal((await watch(h, b, id, 9)).json.counted, false, 'same account, same day');
    assert.equal((await stats()).views, 1);
    assert.equal((await watch(h, c, id)).json.counted, true);
    assert.equal((await stats()).views, 2);
    h.clock.t += DAY; // a new day: the same account is a new unique-view row but the same viewer for "unique views"
    assert.equal((await watch(h, b, id)).json.counted, true);
    assert.equal((await stats()).views, 2, 'unique viewers, not raw hits');
    // Anonymous page view: counted once per (IP, UA) per day; link-preview bots never count.
    await fetch(`${h.base}/c/${id}`, { headers: { 'user-agent': 'Mozilla/5.0 test' } });
    await fetch(`${h.base}/c/${id}`, { headers: { 'user-agent': 'Mozilla/5.0 test' } });
    assert.equal((await stats()).views, 3);
    await fetch(`${h.base}/c/${id}`, { headers: { 'user-agent': 'Discordbot/2.0' } });
    assert.equal((await stats()).views, 3);
    assert.equal((await h.call('POST', `/v1/clips/${id}/view`, { token: b.token, body: { watchedSeconds: -1 } })).status, 400);
    assert.equal((await h.call('POST', `/v1/clips/${id}/view`, { body: {} })).status, 401);
  } finally { await h.close(); }
});

test('reactions: small fixed set, one per account, change/remove, counted; rate limited', async () => {
  const h = await harness();
  try {
    const a = await h.signIn('alice'); const b = await h.signIn('bob');
    const { id } = await h.publish(a.token);
    const react = (u: User, kind: string) => h.call('PUT', `/v1/clips/${id}/reaction`, { token: u.token, body: { kind } });
    assert.equal((await react(b, 'hype')).json.stats.reactions.hype, 1);
    assert.equal((await react(b, 'gg')).json.stats.reactions.gg, 1);
    const after = (await h.call('GET', `/v1/clips/${id}`, { token: b.token })).json.stats;
    assert.deepEqual([after.reactions.hype, after.reactions.gg, after.viewer.reaction], [0, 1, 'gg']);
    assert.equal((await react(b, '🔥')).status, 400);
    assert.equal((await react(b, 'lol')).status, 400);
    assert.equal((await h.call('DELETE', `/v1/clips/${id}/reaction`, { token: b.token })).json.stats.reactions.gg, 0);
    assert.equal((await h.call('PUT', `/v1/clips/${id}/reaction`, { body: { kind: 'gg' } })).status, 401);
    let limited = 0;
    for (let i = 0; i < 35; i++) if ((await react(b, i % 2 ? 'gg' : 'l')).status === 429) limited++;
    assert.ok(limited >= 4, '30 reactions/min');
  } finally { await h.close(); }
});

test('comments: length cap, edit, delete (author / clip owner / staff), report, rate limits, comments-off, blocks', async () => {
  const h = await harness({ COMMUNITY_ADMINS: 'fake:boss' });
  try {
    const a = await h.signIn('alice'); const b = await h.signIn('bob'); const boss = await h.signIn('boss');
    const { id } = await h.publish(a.token);
    const post = (u: User, body: unknown) => h.call('POST', `/v1/clips/${id}/comments`, { token: u.token, body: { body } });
    const first = await post(b, 'Nice dive!');
    assert.equal(first.status, 201);
    assert.deepEqual([first.json.mine, first.json.canDelete, first.json.author.displayName], [true, true, 'bob']);
    assert.equal((await post(b, '')).status, 400);
    assert.equal((await post(b, '   ')).status, 400);
    assert.equal((await post(b, 'x'.repeat(301))).json.code, 'comment_too_long');
    assert.equal((await post(b, 'bad \u0007 char')).status, 400);
    h.clock.t += 4000;
    assert.equal((await post(b, 'x'.repeat(300))).status, 201, '300 is allowed');
    h.clock.t += 4000;
    assert.equal((await post(b, 'Nice dive!')).json.code, 'duplicate');
    assert.equal((await h.call('POST', `/v1/clips/${id}/comments`, { token: b.token, body: { body: 'hi', extra: 1 } })).status, 400);
    assert.equal((await h.call('POST', `/v1/clips/${id}/comments`, { body: { body: 'anon' } })).status, 401);
    // Readable signed-out, newest first, with per-viewer flags.
    const list = (await h.call('GET', `/v1/clips/${id}/comments`)).json;
    assert.equal(list.comments.length, 2); assert.equal(list.comments[0].body.length, 300); assert.equal(list.comments[0].mine, false);
    assert.equal((await h.call('GET', `/v1/clips/${id}`, { token: a.token })).json.stats.comments, 2);
    // Edit: author only, marks edited.
    const cid = first.json.id;
    assert.equal((await h.call('PATCH', `/v1/comments/${cid}`, { token: a.token, body: { body: 'hijack' } })).status, 403);
    h.clock.t += 5000;
    const ed = await h.call('PATCH', `/v1/comments/${cid}`, { token: b.token, body: { body: 'Nice dive, GG' } });
    assert.equal(ed.json.body, 'Nice dive, GG'); assert.ok(ed.json.editedAt);
    assert.equal((await h.call('PATCH', `/v1/comments/${cid}`, { token: b.token, body: { body: 'y'.repeat(400) } })).status, 400);
    // Report a comment: needs a sign-in, owner of the comment cannot report itself, shows up for staff.
    assert.equal((await h.call('POST', '/v1/reports', { token: b.token, body: { targetType: 'comment', targetId: cid, reason: 'spam' } })).status, 400);
    assert.equal((await h.call('POST', '/v1/reports', { token: a.token, body: { targetType: 'comment', targetId: cid, reason: 'harassment', note: 'rude' } })).status, 201);
    const rep = (await h.call('GET', '/v1/admin/reports', { token: boss.token })).json.reports[0];
    assert.equal(rep.target_type, 'comment'); assert.equal(rep.target.body, 'Nice dive, GG'); assert.equal(rep.target.author, 'bob');
    // Delete: a stranger cannot; the clip owner can; staff can (audit-logged).
    const third = await h.signIn('cara');
    h.clock.t += 4000;
    const cc = await post(third, 'cara here');
    assert.equal((await h.call('DELETE', `/v1/comments/${cid}`, { token: third.token })).status, 403);
    assert.equal((await h.call('DELETE', `/v1/comments/${cc.json.id}`, { token: a.token })).status, 200);
    assert.equal((await h.call('DELETE', `/v1/comments/${cid}`, { token: boss.token })).status, 200);
    assert.ok(h.db.prepare(`SELECT 1 x FROM mod_actions WHERE action='remove-comment' AND target_id=?`).get(cid));
    assert.equal((await h.call('GET', `/v1/clips/${id}/comments`)).json.comments.length, 1);
    // Blocked authors are hidden from the blocker.
    await h.call('PUT', `/v1/blocks/${b.id}`, { token: a.token });
    assert.equal((await h.call('GET', `/v1/clips/${id}/comments`, { token: a.token })).json.comments.length, 0);
    await h.call('DELETE', `/v1/blocks/${b.id}`, { token: a.token });
    // Comments off: owner can still post, others cannot.
    await h.call('PATCH', `/v1/clips/${id}`, { token: a.token, body: { commentsEnabled: false } });
    h.clock.t += 4000;
    assert.equal((await post(third, 'hello?')).json.code, 'comments_off');
    assert.equal((await post(a, 'owner note')).status, 201);
    assert.equal((await h.call('GET', `/v1/clips/${id}/comments`)).json.commentsEnabled, false);
  } finally { await h.close(); }
});

test('comment rate limits: 3 s gap, 10/hour for accounts under 7 days, 30/hour after', async () => {
  const h = await harness();
  try {
    const a = await h.signIn('alice'); const young = await h.signIn('young'); const old = await voter(h, 'old', 30);
    const { id } = await h.publish(a.token);
    const post = (u: User, n: number) => h.call('POST', `/v1/clips/${id}/comments`, { token: u.token, body: { body: `comment ${n}` } });
    assert.equal((await post(young, 0)).status, 201);
    assert.equal((await post(young, 1)).json.code, 'rate_limited', 'too fast');
    let ok = 1;
    for (let i = 1; i < 14; i++) { h.clock.t += 4000; if ((await post(young, i)).status === 201) ok++; }
    assert.equal(ok, 10, 'young account: 10 per hour');
    h.clock.t += 3_600_000;
    assert.equal((await post(young, 99)).status, 201, 'window resets');
    ok = 0;
    for (let i = 0; i < 35; i++) { h.clock.t += 4000; if ((await post(old, i)).status === 201) ok++; }
    assert.equal(ok, 30, 'older account: 30 per hour');
  } finally { await h.close(); }
});

test('votes: own clip, public only, must watch, 3 per day, one per clip, new accounts count 0', async () => {
  const h = await harness();
  try {
    const a = await h.signIn('alice'); const v = await voter(h, 'vee'); const fresh = await h.signIn('fresh');
    const clips: string[] = [];
    for (let i = 0; i < 5; i++) clips.push((await h.publish(a.token, { title: `C${i}` })).id);
    const unl = (await h.publish(a.token, { visibility: 'unlisted', title: 'unl' })).id;
    const vote = (u: User, id: string) => h.call('POST', `/v1/clips/${id}/vote`, { token: u.token, body: {} });
    assert.equal((await vote(a, clips[0])).json.code, 'self_vote');
    assert.equal((await vote(v, clips[0])).json.code, 'watch_first', 'no vote without watching');
    await watch(h, v, clips[0], 3);
    assert.equal((await vote(v, clips[0])).json.code, 'watch_first', '3 s is not enough');
    await watch(h, v, clips[0], 6);
    const ok = await vote(v, clips[0]);
    assert.deepEqual([ok.status, ok.json.counted, ok.json.votesLeftToday], [201, true, 2]);
    assert.equal((await vote(v, clips[0])).json.alreadyVoted, true, 'one vote per clip, idempotent');
    assert.equal((await h.call('GET', `/v1/clips/${clips[0]}`)).json.stats.votes, 1);
    await watch(h, v, unl); assert.equal((await vote(v, unl)).json.code, 'not_votable');
    for (const c of clips.slice(1, 3)) { await watch(h, v, c); assert.equal((await vote(v, c)).status, 201); }
    await watch(h, v, clips[3]);
    assert.equal((await vote(v, clips[3])).json.code, 'vote_limit', '3 votes per UTC day');
    h.clock.t += DAY;
    assert.equal((await vote(v, clips[3])).status, 201, 'next day');
    // A brand-new account may vote but it does not count (and is told why, privately).
    await watch(h, fresh, clips[4]);
    const f = await vote(fresh, clips[4]);
    assert.deepEqual([f.json.counted, f.json.reason], [false, 'account_too_new']);
    assert.equal((await h.call('GET', `/v1/clips/${clips[4]}`)).json.stats.votes, 0);
    assert.equal((await h.call('POST', `/v1/clips/${clips[0]}/vote`, { body: {} })).status, 401);
  } finally { await h.close(); }
});

test('votes: velocity cap stops counting a flood on one clip', async () => {
  const h = await harness({ COMMUNITY_VOTE_VELOCITY_PER_HOUR: '3' });
  try {
    const a = await h.signIn('alice');
    const { id } = await h.publish(a.token);
    const results: boolean[] = [];
    for (let i = 0; i < 5; i++) {
      const v = await voter(h, `v${i}`);
      await watch(h, v, id);
      results.push((await h.call('POST', `/v1/clips/${id}/vote`, { token: v.token, body: {} })).json.counted);
    }
    assert.deepEqual(results, [true, true, true, false, false]);
    assert.equal((await h.call('GET', `/v1/clips/${id}`)).json.stats.votes, 3);
  } finally { await h.close(); }
});

async function votesFor(h: Harness, clipId: string, n: number, prefix: string) {
  for (let i = 0; i < n; i++) {
    const v = await voter(h, `${prefix}${i}`);
    await watch(h, v, clipId);
    const r = await h.call('POST', `/v1/clips/${clipId}/vote`, { token: v.token, body: {} });
    assert.equal(r.status, 201, JSON.stringify(r.json));
  }
}

test('Clip of the Day: daily winner frozen from votes, hidden until the day closes, needs 3 distinct voters', async () => {
  const h = await harness();
  try {
    h.clock.t = Date.parse('2027-03-10T10:00:00Z');
    const a = await h.signIn('alice'); const b = await h.signIn('bob');
    const alice1 = (await h.publish(a.token, { title: 'Alice 1' })).id; const bob1 = (await h.publish(b.token, { title: 'Bob 1' })).id;
    await votesFor(h, alice1, 3, 'x'); await votesFor(h, bob1, 4, 'y');
    const today = (await h.call('GET', '/v1/cotd?day=2027-03-10')).json;
    assert.deepEqual([today.pending, today.community, today.featured], [true, null, null], 'totals hidden while the day is open');
    // Day closes; the sweep freezes it (also done lazily on read).
    h.clock.t = Date.parse('2027-03-11T01:00:00Z');
    h.app.sweep();
    const frozen = h.db.prepare('SELECT * FROM cotd WHERE day=?').get('2027-03-10') as any;
    assert.equal(frozen.community_clip_id, bob1); assert.equal(frozen.community_voters, 4);
    const day = (await h.call('GET', '/v1/cotd?day=2027-03-10')).json;
    assert.equal(day.featured.title, 'Bob 1'); assert.equal(day.source, 'community'); assert.equal(day.frozen, true);
    // Later votes cannot change a frozen day.
    await votesFor(h, alice1, 3, 'late');
    h.app.sweep();
    assert.equal((await h.call('GET', '/v1/cotd?day=2027-03-10')).json.featured.title, 'Bob 1');
    // current = the latest featured day.
    assert.equal((await h.call('GET', '/v1/cotd')).json.featured.title, 'Bob 1');
    // Below 3 distinct voters => no community winner.
    h.clock.t = Date.parse('2027-03-12T09:00:00Z');
    const c = await h.signIn('cara'); const lone = (await h.publish(c.token, { title: 'Lone' })).id;
    await votesFor(h, lone, 2, 'z');
    h.clock.t = Date.parse('2027-03-13T01:00:00Z');
    assert.equal((await h.call('GET', '/v1/cotd?day=2027-03-12')).json.featured, null);
    assert.equal((await h.call('GET', '/v1/cotd?day=nope')).status, 400);
  } finally { await h.close(); }
});

test('Clip of the Day anti-gaming: no self-votes, new accounts excluded, voided votes and disqualified clips recompute', async () => {
  const h = await harness({ COMMUNITY_ADMINS: 'fake:boss' });
  try {
    h.clock.t = Date.parse('2027-03-10T10:00:00Z');
    const boss = await h.signIn('boss'); const a = await h.signIn('alice'); const b = await h.signIn('bob');
    const ca = (await h.publish(a.token, { title: 'A' })).id; const cb = (await h.publish(b.token, { title: 'B' })).id;
    // Gaming attempt on A: owner self-vote (refused) + a ring of brand-new accounts (count 0).
    assert.equal((await h.call('POST', `/v1/clips/${ca}/vote`, { token: a.token, body: {} })).json.code, 'self_vote');
    for (let i = 0; i < 6; i++) { const f = await h.signIn(`ring${i}`); await watch(h, f, ca); await h.call('POST', `/v1/clips/${ca}/vote`, { token: f.token, body: {} }); }
    await votesFor(h, cb, 3, 'ok');
    // A gets honest votes too, but fewer voters than B.
    const honest: User[] = [];
    for (let i = 0; i < 3; i++) { const v = await voter(h, `h${i}`); honest.push(v); await watch(h, v, ca); await h.call('POST', `/v1/clips/${ca}/vote`, { token: v.token, body: {} }); }
    h.clock.t = Date.parse('2027-03-11T00:30:00Z');
    h.app.sweep();
    const winner = (await h.call('GET', '/v1/cotd?day=2027-03-10')).json;
    assert.equal(winner.community.voters, 3, 'only counted voters');
    const first = winner.featured.title;
    // Staff voids the winning clip's votes and recomputes; the other clip wins.
    const wid = first === 'A' ? ca : cb;
    assert.equal((await h.call('POST', '/v1/admin/votes/void', { token: boss.token, body: { clipId: wid } })).json.voided >= 3, true);
    await h.call('POST', '/v1/admin/cotd/2027-03-10/recompute', { token: boss.token });
    const after = (await h.call('GET', '/v1/cotd?day=2027-03-10')).json;
    assert.notEqual(after.featured?.title, first);
    // Disqualify the remaining clip: nothing qualifies.
    const other = wid === ca ? cb : ca;
    await h.call('POST', `/v1/admin/clips/${other}/disqualify`, { token: boss.token, body: {} });
    await h.call('POST', '/v1/admin/cotd/2027-03-10/recompute', { token: boss.token });
    assert.equal((await h.call('GET', '/v1/cotd?day=2027-03-10')).json.featured, null);
    assert.equal((await h.call('POST', '/v1/admin/cotd/2027-03-11/recompute', { token: boss.token })).status, 400, 'open day cannot be frozen');
    assert.ok(h.db.prepare(`SELECT 1 x FROM mod_actions WHERE action='void-votes'`).get());
  } finally { await h.close(); }
});

test('Clip of the Day: staff override beats the community pick, can be cleared, appears in the archive; staff only', async () => {
  const h = await harness({ COMMUNITY_ADMINS: 'fake:boss' });
  try {
    h.clock.t = Date.parse('2027-03-10T10:00:00Z');
    const boss = await h.signIn('boss'); const a = await h.signIn('alice'); const b = await h.signIn('bob');
    const ca = (await h.publish(a.token, { title: 'A' })).id; const cb = (await h.publish(b.token, { title: 'B' })).id;
    await votesFor(h, cb, 3, 'v');
    const set = (day: string, clipId: string | null, tok = boss.token) => h.call('POST', '/v1/admin/cotd', { token: tok, body: { day, clipId } });
    assert.equal((await set('2027-03-10', ca, a.token)).status, 403);
    assert.equal((await set('2027-03-10', 'nope')).status, 400);
    assert.equal((await set('2027-03-10', ca)).json.featured.title, 'A', 'staff pick shows for today straight away');
    assert.equal((await h.call('GET', '/v1/cotd')).json.featured.title, 'A');
    h.clock.t = Date.parse('2027-03-11T02:00:00Z');
    const day = (await h.call('GET', '/v1/cotd?day=2027-03-10')).json;
    assert.deepEqual([day.featured.title, day.source, day.community.clip.title, day.staff.clip.title], ['A', 'staff', 'B', 'A']);
    await set('2027-03-10', null);
    assert.equal((await h.call('GET', '/v1/cotd?day=2027-03-10')).json.featured.title, 'B');
    await set('2027-03-10', ca);
    // Archive lists past days, newest first; a removed clip drops out.
    const arch = (await h.call('GET', '/v1/cotd/archive')).json;
    assert.deepEqual(arch.days.map((d: any) => [d.day, d.featured.title]), [['2027-03-10', 'A']]);
    await h.call('POST', `/v1/admin/clips/${ca}/remove`, { token: boss.token, body: { reason: 'takedown' } });
    assert.equal((await h.call('GET', '/v1/cotd/archive')).json.days[0].featured.title, 'B', 'a removed staff pick falls back to the community winner');
    assert.ok(h.db.prepare(`SELECT 1 x FROM mod_actions WHERE action='staff-pick'`).get());
  } finally { await h.close(); }
});

test('leaderboards: by votes or views, per hero, per day/week/all, ineligible clips excluded, labelled as not game stats', async () => {
  const h = await harness();
  try {
    const a = await h.signIn('alice');
    const s1 = (await h.publish(a.token, { title: 'S1', hero: 'Storm' })).id; const s2 = (await h.publish(a.token, { title: 'S2', hero: 'Storm' })).id;
    const h1 = (await h.publish(a.token, { title: 'H1', hero: 'Hela' })).id; const un = (await h.publish(a.token, { title: 'Unl', hero: 'Storm', visibility: 'unlisted' })).id;
    await votesFor(h, s1, 2, 'p'); await votesFor(h, h1, 1, 'q');
    const viewers: User[] = [];
    for (let i = 0; i < 4; i++) viewers.push(await h.signIn(`w${i}`));
    for (const v of viewers) await watch(h, v, s2);
    await watch(h, viewers[0], un);
    const lb = async (qs: string) => (await h.call('GET', `/v1/leaderboards/clips?${qs}`)).json;
    let r = await lb('scope=week&by=votes');
    assert.equal(r.note, 'Ranked by SixStack community votes and views. Not game stats.');
    assert.deepEqual(r.rows.map((x: any) => [x.rank, x.clip.title, x.votes]), [[1, 'S1', 2], [2, 'H1', 1]]);
    r = await lb('scope=week&by=views');
    assert.deepEqual(r.rows.map((x: any) => [x.clip.title, x.views]), [['S2', 4], ['S1', 2], ['H1', 1]], 'unlisted clip never ranked');
    r = await lb('scope=week&by=votes&hero=storm');
    assert.deepEqual(r.rows.map((x: any) => x.clip.title), ['S1']);
    assert.equal((await lb('scope=week&by=votes&hero=Nobody')).rows.length, 0);
    h.clock.t += 8 * DAY;
    assert.equal((await lb('scope=week&by=votes')).rows.length, 0, 'older than a week');
    assert.equal((await lb('scope=all&by=votes')).rows.length, 2);
    assert.equal((await h.call('GET', '/v1/leaderboards/clips?scope=year')).status, 400);
    assert.equal((await h.call('GET', '/v1/leaderboards/clips?by=kills')).status, 400);
  } finally { await h.close(); }
});

test('account creation: setup is required, validated, unique, records consent; other endpoints are blocked until done', async () => {
  const h = await harness();
  try {
    const u = await h.signIn('newbie', 'Newbie', 'n@example.com', { setup: false });
    const me = (await h.call('GET', '/v1/me', { token: u.token })).json;
    assert.equal(me.setupDone, false);
    assert.equal((await h.call('GET', '/v1/me/clips', { token: u.token })).json.code, 'setup_required');
    assert.equal((await h.call('POST', '/v1/clips', { token: u.token, body: {} })).json.code, 'setup_required');
    assert.equal((await h.call('GET', '/v1/feed', { token: u.token })).status, 200, 'browsing is fine');
    const avail = (name: string) => h.call('GET', `/v1/me/name-available?name=${encodeURIComponent(name)}`, { token: u.token });
    assert.deepEqual((await avail('ok_name')).json, { available: true });
    assert.equal((await avail('a')).json.available, false);
    assert.equal((await avail('shit_head')).json.available, false);
    const taken = await h.signIn('other', 'Takenname');
    assert.match((await avail('takenNAME')).json.problem, /taken/);
    const good = { displayName: 'Newbie', ageConfirmed: true, acceptTerms: true, acceptPrivacy: true };
    assert.equal((await h.setup(u.token, { ...good, ageConfirmed: false })).json.code, 'age_required');
    assert.equal((await h.setup(u.token, { ...good, acceptTerms: false })).json.code, 'terms_required');
    assert.equal((await h.setup(u.token, { ...good, termsVersion: 'old' })).json.code, 'terms_required');
    assert.equal((await h.setup(u.token, { ...good, displayName: 'Takenname' })).status, 409);
    assert.equal((await h.setup(u.token, { ...good, displayName: 'x' })).status, 400);
    assert.equal((await h.setup(u.token, { ...good, gameUsername: 'a<b>' })).json.code, 'bad_game_username');
    assert.equal((await h.setup(u.token, { ...good, surprise: 1 })).json.code, 'unknown_field');
    const done = await h.setup(u.token, { ...good, gameUsername: 'StormMain99' });
    assert.equal(done.status, 201);
    assert.deepEqual([done.json.setupDone, done.json.displayName, done.json.gameUsername], [true, 'Newbie', 'StormMain99']);
    assert.equal((await h.setup(u.token, good)).json.code, 'already_setup');
    assert.deepEqual((h.db.prepare(`SELECT kind FROM consents WHERE account_id=? ORDER BY kind`).all(u.id) as any[]).map((r) => r.kind), ['privacy', 'terms']);
    assert.ok((h.db.prepare('SELECT age_confirmed_at a FROM accounts WHERE id=?').get(u.id) as any).a);
    assert.equal((await h.call('GET', '/v1/me/clips', { token: u.token })).status, 200);
    // The in-game name is private: no public view exposes it.
    const pub = await h.publish(u.token);
    assert.ok(!JSON.stringify((await h.call('GET', `/v1/clips/${pub.id}`)).json).includes('StormMain99'));
    assert.ok(!(await h.call('GET', `/c/${pub.id}`)).text.includes('StormMain99'));
    assert.equal((await h.call('PATCH', '/v1/me', { token: u.token, body: { displayName: 'NewName' } })).json.displayName, 'NewName');
    assert.equal(taken.id.length > 0, true);
  } finally { await h.close(); }
});

test('sign-in errors go back to the app with a code; beta allow-list rejection and suspension are explicit', async () => {
  const h = await harness({ COMMUNITY_ALLOW: 'fake:friend' });
  try {
    const start = async () => {
      const c = 'A'.repeat(43);
      return (await h.call('POST', '/v1/auth/start', { body: { provider: 'fake', challenge: c, clientRedirect: 'http://127.0.0.1:5555/cb' } })).json.state as string;
    };
    const cb = (state: string, code: string) => h.call('GET', `/v1/auth/callback?code=${encodeURIComponent(code)}&state=${state}`);
    const denied = await cb(await start(), 'fake:stranger:Stranger');
    assert.equal(denied.status, 302);
    assert.equal(new URL(denied.headers.get('location')!).searchParams.get('error'), 'not_allowed');
    const cancelled = await h.call('GET', `/v1/auth/callback?error=access_denied&state=${await start()}`);
    assert.equal(new URL(cancelled.headers.get('location')!).searchParams.get('error'), 'cancelled');
    const bad = await cb(await start(), 'garbage');
    assert.equal(new URL(bad.headers.get('location')!).searchParams.get('error'), 'provider');
    // An unknown/expired state has nowhere safe to redirect: a styled page explains the next step.
    const lost = await cb('nope', 'fake:friend:F');
    assert.equal(lost.status, 400);
    assert.match(lost.text, /expired/); assert.match(lost.text, /Return to SixStack/);
    assert.match(lost.headers.get('content-security-policy') ?? '', /default-src 'none'/);
    assert.equal((await cb(await start(), 'fake:friend:Friend')).status, 302);
  } finally { await h.close(); }
});

test('admin console: staff-only API + cookie sign-in; reports/clips/accounts/audit/overview work; non-staff are refused', async () => {
  const h = await harness({ COMMUNITY_ADMINS: 'fake:boss', COMMUNITY_ALLOW: 'fake:boss,fake:alice,fake:bob' });
  try {
    const page = await h.call('GET', '/admin');
    assert.equal(page.status, 200); assert.match(page.text, /Staff console/);
    assert.match(page.headers.get('content-security-policy')!, /script-src 'self'/);
    const js = await h.call('GET', '/admin/app.js');
    assert.equal(js.status, 200); assert.match(js.headers.get('content-type')!, /javascript/);
    assert.ok(!/innerHTML/.test(js.text), 'console writes text only');
    // Cookie sign-in through the same OAuth flow: only staff get a cookie.
    const login = await h.call('GET', '/admin/login?provider=fake');
    assert.equal(login.status, 302);
    const state = new URL(login.headers.get('location')!).searchParams.get('state')!;
    const nonStaff = await h.call('GET', `/v1/auth/callback?code=${encodeURIComponent('fake:alice:Alice')}&state=${state}`);
    assert.equal(nonStaff.status, 400); assert.equal(nonStaff.headers.get('set-cookie'), null);
    const state2 = new URL((await h.call('GET', '/admin/login?provider=fake')).headers.get('location')!).searchParams.get('state')!;
    const ok = await h.call('GET', `/v1/auth/callback?code=${encodeURIComponent('fake:boss:Boss')}&state=${state2}`);
    assert.equal(ok.status, 302); assert.equal(ok.headers.get('location'), '/admin');
    const cookie = ok.headers.get('set-cookie')!;
    assert.match(cookie, /HttpOnly/); assert.match(cookie, /SameSite=Strict/);
    const c = cookie.split(';')[0];
    const viaCookie = (path: string, extra: Record<string, string> = {}) => h.call('GET', path, { headers: { cookie: c, ...extra } });
    assert.equal((await viaCookie('/v1/admin/overview')).status, 401, 'cookie alone is not enough (CSRF header required)');
    const ov = await viaCookie('/v1/admin/overview', { 'x-sixstack-admin': '1' });
    assert.equal(ov.status, 200); assert.equal(ov.json.storage.totalBytes, 45 * 1024 ** 3);
    assert.equal((await h.call('POST', '/admin/logout', { headers: { cookie: c, 'x-sixstack-admin': '1' } })).status, 200);
    assert.equal((await viaCookie('/v1/admin/overview', { 'x-sixstack-admin': '1' })).status, 401, 'logout kills the session');

    // Bearer API as the owner.
    const boss = await h.signIn('boss'); const a = await h.signIn('alice'); const b = await h.signIn('bob');
    const clip = (await h.publish(a.token, { title: 'Spicy' })).id;
    assert.equal((await h.call('GET', '/v1/admin/overview', { token: a.token })).status, 403);
    for (const u of [b]) await h.call('POST', '/v1/reports', { token: u.token, body: { targetType: 'clip', targetId: clip, reason: 'nsfw' } });
    const reps = (await h.call('GET', '/v1/admin/reports', { token: boss.token })).json.reports;
    assert.equal(reps.length, 1); assert.equal(reps[0].target.title, 'Spicy'); assert.equal(reps[0].reporter, 'bob');
    assert.equal((await h.call('GET', '/v1/admin/clips?filter=recent&q=spic', { token: boss.token })).json.clips[0].reports, 1);
    assert.equal((await h.call('GET', '/v1/admin/clips?q=%25', { token: boss.token })).json.clips.length, 0, 'LIKE wildcards are escaped');
    assert.equal((await h.call('POST', `/v1/admin/clips/${clip}/limit`, { token: boss.token, body: { reason: 'review' } })).status, 200);
    assert.equal((await h.call('GET', `/c/${clip}`)).status, 404);
    assert.equal((await h.call('POST', `/v1/admin/clips/${clip}/approve`, { token: boss.token })).status, 200);
    assert.equal((await h.call('GET', '/v1/admin/accounts?q=ali', { token: boss.token })).json.accounts[0].display_name.toLowerCase(), 'alice');
    assert.equal((await h.call('POST', `/v1/admin/accounts/${a.id}/suspend`, { token: boss.token, body: { reason: 'spam' } })).status, 200);
    assert.equal((await h.call('GET', '/v1/feed')).json.clips.length, 0, 'suspension hides content');
    assert.equal((await h.call('POST', `/v1/admin/accounts/${a.id}/restore`, { token: boss.token })).status, 200);
    const audit = (await h.call('GET', '/v1/admin/audit', { token: boss.token })).json.actions.map((x: any) => x.action);
    assert.ok(['limit', 'approve', 'suspend', 'restore'].every((x) => audit.includes(x)));
  } finally { await h.close(); }
});

test('owner limits are the config defaults: 45 GB total, 5 GB per user, 60 s clips, 30-day deletion grace; server_full is enforced', async () => {
  const h = await harness();
  try {
    assert.equal(h.config.totalQuotaBytes, 45 * 1024 ** 3);
    assert.equal(h.config.quotaBytes, 5 * 1024 ** 3);
    assert.equal(h.config.maxClipSeconds, 60);
    assert.equal(h.config.deletionGraceDays, 30);
    const info = (await h.call('GET', '/v1/providers')).json.info;
    assert.deepEqual([info.limits.maxClipSeconds, info.limits.perUserBytes, info.limits.totalBytes, info.limits.deletionGraceDays], [60, 5 * 1024 ** 3, 45 * 1024 ** 3, 30]);
  } finally { await h.close(); }
  const small = await harness({ COMMUNITY_TOTAL_QUOTA_GB: '0.00005' }); // ~54 KB total
  try {
    const a = await small.signIn('alice'); const b = await small.signIn('bob');
    assert.equal((await small.publish(a.token, {}, mp4(10, 30_000))).res.status, 200);
    const full = await small.publish(b.token, {}, mp4(10, 30_000));
    assert.equal(full.res.status, 507); assert.equal(full.res.json.code, 'server_full');
  } finally { await small.close(); }
  const longer = await harness({});
  try {
    const a = await longer.signIn('alice');
    assert.equal((await longer.publish(a.token, {}, mp4(61))).res.json.code, 'clip_too_long');
    assert.equal((await longer.publish(a.token, {}, mp4(60))).res.status, 200);
  } finally { await longer.close(); }
});

test('public pages: newest feed, clip page with social meta + comments, Clip of the Day archive, terms/privacy; all escaped', async () => {
  const h = await harness();
  try {
    const a = await h.signIn('alice'); const b = await h.signIn('bob');
    const { id } = await h.publish(a.token, { title: '<script>alert(1)</script> Penta', finals: 5 });
    await h.call('POST', `/v1/clips/${id}/comments`, { token: b.token, body: { body: '<img src=x onerror=alert(1)>' } });
    await h.call('PUT', `/v1/clips/${id}/reaction`, { token: b.token, body: { kind: 'hype' } });
    const home = await h.call('GET', '/');
    assert.equal(home.status, 200); assert.ok(!home.text.includes('<script>alert')); assert.match(home.text, /&lt;script&gt;/);
    assert.match(home.text, /<img src="[^"]*\/thumb\//);
    const pageRes = await h.call('GET', `/c/${id}`);
    assert.match(pageRes.text, /og:image/); assert.match(pageRes.text, /og:video/);
    assert.ok(!pageRes.text.includes('<img src=x'), 'comment escaped'); assert.match(pageRes.text, /5 finals/); assert.match(pageRes.text, /hype 1/);
    assert.match(pageRes.headers.get('content-security-policy')!, /default-src 'none'/);
    assert.equal((await h.call('GET', '/cotd')).status, 200);
    for (const [p, re] of [['/terms', /13 or older/], ['/privacy', /never see or store|No passwords/]] as const) { const r = await h.call('GET', p); assert.equal(r.status, 200); assert.match(r.text, re); }
    assert.equal((await h.call('GET', '/c/nope')).status, 404);
  } finally { await h.close(); }
});

test('per-IP limits use the forwarded client address only when the socket peer is loopback (Funnel/serve); never a client-supplied one', async () => {
  const h = await harness();
  try {
    const hit = (ip: string) => fetch(`${h.base}/health`, { headers: { 'x-forwarded-for': ip } }).then((r) => r.status);
    // The test client IS a loopback peer (like Tailscale serve), so each forwarded address gets its own bucket...
    let blocked = 0;
    for (let i = 0; i < 650; i++) if (await hit('203.0.113.9') === 429) blocked++;
    assert.ok(blocked >= 40, 'one noisy client is limited');
    assert.equal(await hit('203.0.113.10'), 200, '...without starving everyone else behind the same proxy');
    // A spoofed leading entry cannot dodge the limit: the proxy-appended (last) entry is the one used.
    assert.equal(await hit('1.2.3.4, 203.0.113.9'), 429);
    assert.equal(await hit('not-an-ip'), 200, 'garbage falls back to the socket address');
  } finally { await h.close(); }
});
