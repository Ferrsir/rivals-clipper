/** Feed, views, reactions, comments, up-votes, Clip of the Day and community leaderboards (design §3, COM-A5..A9). */
import crypto from 'node:crypto';
import { LEADERBOARD_SCOPES, MAX_COMMENT_LENGTH, REACTION_KINDS, REACTION_WEIGHTS, isFeedEligible, leaderboardScore, rankClipLeaderboard, rankClipOfDay, voteWeight, type CandidateClip, type CotdResult, type FeedSort, type LeaderboardScope, type VoteInput } from '../../src/shared/community';
import { ApiError, DAY, dayKey, dayStart, newId, type AppCtx, type Row } from './kit';

export const LEADERBOARD_NOTE = 'Ranked by SixStack community votes and views. Not game stats.';
const HERO_RE = /^[A-Za-z0-9 .'&-]{1,40}$/;
const PAGE = 20;
/** SQL for a clip's net reaction score since `?` (one bind). Self-reactions and inactive accounts never count. */
const reactionNetSql = (clipCol: string, ownerCol: string) => `(SELECT COALESCE(SUM(CASE rx.kind ${Object.entries(REACTION_WEIGHTS).map(([k, w]) => `WHEN '${k}' THEN ${w}`).join(' ')} ELSE 0 END),0)
  FROM reactions rx JOIN accounts ra ON ra.id=rx.account_id WHERE rx.clip_id=${clipCol} AND rx.account_id!=${ownerCol} AND ra.status='active' AND rx.created_at>=?)`;

export interface Social {
  feed(o: { sort: FeedSort; hero?: string; cursor?: string; limit?: number; viewerId?: string }): { clips: Row[]; nextCursor?: string };
  heroes(): Array<{ hero: string; clips: number }>;
  cotdFor(day: string, viewerId?: string): Row;
  cotdCurrent(viewerId?: string): Row;
  cotdArchive(cursor?: string, viewerId?: string): { days: Row[]; nextCursor?: string };
  leaderboard(o: { scope: LeaderboardScope; by: 'votes' | 'views'; hero?: string; limit?: number; viewerId?: string }): Row;
  freezeThrough(lastDay: string): void;
  recomputeDay(day: string): Row | undefined;
  setStaffPick(day: string, clipId: string | null, actor: string): void;
  recordAnonView(clip: Row, ip: string, ua: string): void;
  comments(clipId: string, viewerId: string | undefined, cursor?: string, limit?: number): { comments: Row[]; nextCursor?: string };
  velocityFlags(): Row[];
}

export function registerSocial(c0: AppCtx): Social {
  const { config, q, add, now, limit, readJson, exact, str, viewable, clipView, ownerName, rules, blockFilter } = c0;

  const eligible = `c.visibility='public' AND c.moderation='approved' AND c.upload_state='ready' AND a.status='active' AND a.setup_done=1`;
  const heroParam = (h: unknown): string | undefined => {
    if (h === undefined || h === null || h === '') return undefined;
    if (typeof h !== 'string' || !HERO_RE.test(h)) throw new ApiError(400, 'bad_hero', 'Invalid hero.');
    return h;
  };
  const clipOrThrow = (id: string, viewerId?: string): Row => {
    const clip = viewable(q.get('SELECT * FROM clips WHERE id=?', id), viewerId);
    if (!clip || clip.upload_state !== 'ready') throw new ApiError(404, 'not_found', 'Clip not found.');
    return clip;
  };

  // ---------- feed ----------
  function feed(o: Parameters<Social['feed']>[0]) {
    const lim = Math.min(50, Math.max(1, Math.floor(o.limit ?? PAGE)));
    const bf = blockFilter('c.owner_id', o.viewerId);
    const heroSql = o.hero ? 'AND c.hero = ? COLLATE NOCASE' : '';
    const heroP = o.hero ? [o.hero] : [];
    let rows: Row[];
    if (o.sort === 'new') {
      const [cAt, cId] = o.cursor ? o.cursor.split('.') : ['', ''];
      if (o.cursor && (!/^\d+$/.test(cAt) || !cId)) throw new ApiError(400, 'bad_cursor', 'Invalid cursor.');
      rows = q.all(`SELECT c.* FROM clips c JOIN accounts a ON a.id=c.owner_id WHERE ${eligible} ${heroSql} ${bf.sql}
        ${o.cursor ? 'AND (c.published_at < ? OR (c.published_at = ? AND c.id < ?))' : ''}
        ORDER BY c.published_at DESC, c.id DESC LIMIT ?`, ...heroP, ...bf.params, ...(o.cursor ? [Number(cAt), Number(cAt), cId] : []), lim + 1);
      const page = rows.slice(0, lim);
      const last = page[page.length - 1];
      return { clips: page.map((r) => clipView(r, o.viewerId)), nextCursor: rows.length > lim ? `${last.published_at}.${last.id}` : undefined };
    }
    const offset = o.cursor ? Number(/^o(\d+)$/.exec(o.cursor)?.[1] ?? NaN) : 0;
    if (!Number.isFinite(offset)) throw new ApiError(400, 'bad_cursor', 'Invalid cursor.');
    const since = now() - (o.sort === 'top_day' ? DAY : 7 * DAY);
    rows = q.all(`SELECT * FROM (SELECT c.*, (SELECT COALESCE(SUM(v.weight),0) FROM votes v WHERE v.clip_id=c.id AND v.voided=0 AND v.weight>0 AND v.at>=?) + ${reactionNetSql('c.id', 'c.owner_id')} AS score
      FROM clips c JOIN accounts a ON a.id=c.owner_id WHERE ${eligible} ${heroSql} ${bf.sql}) WHERE score > 0
      ORDER BY score DESC, published_at DESC, id DESC LIMIT ? OFFSET ?`, since, since, ...heroP, ...bf.params, lim + 1, offset);
    return { clips: rows.slice(0, lim).map((r) => clipView(r, o.viewerId)), nextCursor: rows.length > lim ? `o${offset + lim}` : undefined };
  }

  add('GET', '/v1/feed', 'optional', (c) => {
    const sort = (c.url.searchParams.get('sort') ?? 'new') as FeedSort;
    if (!['new', 'top_day', 'top_week'].includes(sort)) throw new ApiError(400, 'bad_sort', 'sort must be new, top_day or top_week.');
    return { sort, ...feed({ sort, hero: heroParam(c.url.searchParams.get('hero')), cursor: c.url.searchParams.get('cursor') ?? undefined, limit: Number(c.url.searchParams.get('limit')) || undefined, viewerId: c.account?.id }) };
  });

  const heroes = () => q.all(`SELECT c.hero hero, COUNT(*) clips FROM clips c JOIN accounts a ON a.id=c.owner_id WHERE ${eligible} AND c.hero IS NOT NULL GROUP BY c.hero COLLATE NOCASE ORDER BY clips DESC, hero LIMIT 100`) as Array<{ hero: string; clips: number }>;
  add('GET', '/v1/heroes', 'optional', () => ({ heroes: heroes() }));

  // ---------- views (deduped per account per day; anonymous page views per daily-salted hash) ----------
  function addView(clipId: string, viewerKey: string, watched: number): boolean {
    const t = now();
    const day = Math.floor(t / DAY);
    const r = q.run('INSERT OR IGNORE INTO views (clip_id, viewer_key, day, at, watched_seconds) VALUES (?,?,?,?,?)', clipId, viewerKey, day, t, watched);
    if (r.changes) return true;
    q.run('UPDATE views SET watched_seconds = MAX(watched_seconds, ?) WHERE clip_id=? AND viewer_key=? AND day=?', watched, clipId, viewerKey, day);
    return false;
  }

  add('POST', '/v1/clips/:id/view', 'user', async (c) => {
    limit(`view:${c.account!.id}`, 60, 60_000);
    const b = await readJson(c.req);
    exact(b, ['watchedSeconds']);
    const watched = b.watchedSeconds === undefined ? 0 : Number(b.watchedSeconds);
    if (!Number.isFinite(watched) || watched < 0) throw new ApiError(400, 'bad_field', 'watchedSeconds is invalid.');
    const clip = clipOrThrow(c.params[0], c.account!.id);
    if (clip.owner_id === c.account!.id) return { counted: false, reason: 'own_clip' };
    return { counted: addView(clip.id, c.account!.id, Math.min(watched, 3600)) };
  });

  const BOT = /bot|crawler|spider|preview|discord|slack|telegram|whatsapp|facebookexternalhit|curl|wget|python-requests/i;
  function recordAnonView(clip: Row, ip: string, ua: string) {
    if (BOT.test(ua)) return; // link-preview fetchers are not viewers
    const salt = crypto.createHmac('sha256', config.signingSecret).update('view-salt\n' + dayKey(now())).digest();
    const key = 's:' + crypto.createHmac('sha256', salt).update(`${ip}\n${ua}`).digest('base64url').slice(0, 22);
    addView(clip.id, key, 0);
  }

  // ---------- reactions ----------
  add('PUT', '/v1/clips/:id/reaction', 'user', async (c) => {
    limit(`rx:${c.account!.id}`, 30, 60_000);
    const b = await readJson(c.req);
    exact(b, ['kind'], ['kind']);
    if (!REACTION_KINDS.includes(b.kind)) throw new ApiError(400, 'bad_reaction', `Reaction must be one of: ${REACTION_KINDS.join(', ')}.`);
    const clip = clipOrThrow(c.params[0], c.account!.id);
    q.run('INSERT INTO reactions (clip_id, account_id, kind, created_at) VALUES (?,?,?,?) ON CONFLICT(clip_id, account_id) DO UPDATE SET kind=excluded.kind, created_at=excluded.created_at', clip.id, c.account!.id, b.kind, now());
    return clipView(clip, c.account!.id);
  });
  add('DELETE', '/v1/clips/:id/reaction', 'user', (c) => {
    limit(`rx:${c.account!.id}`, 30, 60_000);
    const clip = clipOrThrow(c.params[0], c.account!.id);
    q.run('DELETE FROM reactions WHERE clip_id=? AND account_id=?', clip.id, c.account!.id);
    return clipView(clip, c.account!.id);
  });

  // ---------- likes (the heart; separate from reactions and never used for ranking) ----------
  add('PUT', '/v1/clips/:id/like', 'user', (c) => {
    limit(`like:${c.account!.id}`, 60, 60_000);
    const clip = clipOrThrow(c.params[0], c.account!.id);
    q.run('INSERT OR IGNORE INTO likes (clip_id, account_id, created_at) VALUES (?,?,?)', clip.id, c.account!.id, now());
    return clipView(clip, c.account!.id);
  });
  add('DELETE', '/v1/clips/:id/like', 'user', (c) => {
    limit(`like:${c.account!.id}`, 60, 60_000);
    const clip = clipOrThrow(c.params[0], c.account!.id);
    q.run('DELETE FROM likes WHERE clip_id=? AND account_id=?', clip.id, c.account!.id);
    return clipView(clip, c.account!.id);
  });

  // ---------- comments ----------
  const commentView = (r: Row, viewerId: string | undefined, clipOwner: string, staff = false) => ({
    id: r.id, clipId: r.clip_id, author: { id: r.account_id, displayName: ownerName(r.account_id) }, body: r.body,
    createdAt: r.created_at, editedAt: r.edited_at ?? undefined,
    mine: viewerId === r.account_id, canDelete: viewerId === r.account_id || viewerId === clipOwner || staff,
  });

  function comments(clipId: string, viewerId: string | undefined, cursor?: string, lim = PAGE) {
    const clip = q.get('SELECT owner_id FROM clips WHERE id=?', clipId)!;
    const bf = blockFilter('cm.account_id', viewerId);
    const [cAt, cId] = cursor ? cursor.split('.') : ['', ''];
    if (cursor && (!/^\d+$/.test(cAt) || !cId)) throw new ApiError(400, 'bad_cursor', 'Invalid cursor.');
    const rows = q.all(`SELECT cm.* FROM comments cm JOIN accounts a ON a.id=cm.account_id WHERE cm.clip_id=? AND a.status='active' AND a.setup_done=1 ${bf.sql}
      ${cursor ? 'AND (cm.created_at < ? OR (cm.created_at = ? AND cm.id < ?))' : ''} ORDER BY cm.created_at DESC, cm.id DESC LIMIT ?`,
      clipId, ...bf.params, ...(cursor ? [Number(cAt), Number(cAt), cId] : []), lim + 1);
    const staff = !!viewerId && q.get('SELECT role FROM accounts WHERE id=?', viewerId)?.role === 'staff';
    const page = rows.slice(0, lim);
    const last = page[page.length - 1];
    return { comments: page.map((r) => commentView(r, viewerId, clip.owner_id, staff)), nextCursor: rows.length > lim ? `${last.created_at}.${last.id}` : undefined };
  }

  add('GET', '/v1/clips/:id/comments', 'optional', (c) => {
    const clip = clipOrThrow(c.params[0], c.account?.id);
    return { commentsEnabled: !clip.comments_off, ...comments(clip.id, c.account?.id, c.url.searchParams.get('cursor') ?? undefined) };
  });

  const cleanBody = (v: unknown): string => {
    if (typeof v !== 'string') throw new ApiError(400, 'bad_comment', 'Write a comment first.');
    const t = v.replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
    if (!t) throw new ApiError(400, 'bad_comment', 'Write a comment first.');
    if (t.length > MAX_COMMENT_LENGTH) throw new ApiError(400, 'comment_too_long', `Comments are limited to ${MAX_COMMENT_LENGTH} characters.`);
    if (/[\u0000-\u0008\u000b-\u001f\u007f]/.test(t)) throw new ApiError(400, 'bad_comment', 'Comments cannot contain control characters.');
    return t;
  };

  add('POST', '/v1/clips/:id/comments', 'user', async (c) => {
    const acct = c.account!;
    const b = await readJson(c.req);
    exact(b, ['body'], ['body']);
    const body = cleanBody(b.body);
    const clip = clipOrThrow(c.params[0], acct.id);
    if (clip.comments_off && clip.owner_id !== acct.id) throw new ApiError(403, 'comments_off', 'The uploader turned comments off for this clip.');
    // Young accounts get a tighter hourly cap (design §3.4); everyone has a short gap and a duplicate check.
    limit(`cmgap:${acct.id}`, 1, 3_000);
    limit(`cm:${acct.id}`, now() - acct.created_at < 7 * DAY ? 10 : 30, 3_600_000);
    if (q.get('SELECT 1 x FROM comments WHERE clip_id=? AND account_id=? AND body=? AND created_at > ?', clip.id, acct.id, body, now() - 600_000)) throw new ApiError(409, 'duplicate', 'You already posted that comment.');
    const id = newId(9);
    q.run('INSERT INTO comments (id, clip_id, account_id, body, created_at) VALUES (?,?,?,?,?)', id, clip.id, acct.id, body, now());
    c.res.statusCode = 201;
    return commentView(q.get('SELECT * FROM comments WHERE id=?', id)!, acct.id, clip.owner_id);
  });

  const commentOr404 = (id: string) => {
    const cm = q.get('SELECT * FROM comments WHERE id=?', id);
    if (!cm) throw new ApiError(404, 'not_found', 'Comment not found.');
    return cm;
  };

  add('PATCH', '/v1/comments/:id', 'user', async (c) => {
    const cm = commentOr404(c.params[0]);
    if (cm.account_id !== c.account!.id) throw new ApiError(403, 'forbidden', 'You can only edit your own comments.');
    const b = await readJson(c.req);
    exact(b, ['body'], ['body']);
    const body = cleanBody(b.body);
    const clip = clipOrThrow(cm.clip_id, c.account!.id);
    limit(`cmedit:${c.account!.id}`, 30, 3_600_000);
    q.run('UPDATE comments SET body=?, edited_at=? WHERE id=?', body, now(), cm.id);
    return commentView(q.get('SELECT * FROM comments WHERE id=?', cm.id)!, c.account!.id, clip.owner_id);
  });

  add('DELETE', '/v1/comments/:id', 'user', (c) => {
    const cm = commentOr404(c.params[0]);
    const clip = q.get('SELECT owner_id FROM clips WHERE id=?', cm.clip_id);
    const staff = c.account!.role === 'staff';
    if (cm.account_id !== c.account!.id && clip?.owner_id !== c.account!.id && !staff) throw new ApiError(403, 'forbidden', 'You cannot delete that comment.');
    q.run('DELETE FROM comments WHERE id=?', cm.id);
    if (staff && cm.account_id !== c.account!.id) c0.audit(c.account!.id, 'comment', cm.id, 'remove-comment');
    return { ok: true };
  });

  // ---------- up-votes ----------
  add('POST', '/v1/clips/:id/vote', 'user', async (c) => {
    const acct = c.account!;
    const b = await readJson(c.req);
    exact(b, []);
    limit(`vote:${acct.id}`, 10, 60_000);
    const clip = clipOrThrow(c.params[0], acct.id);
    if (clip.owner_id === acct.id) throw new ApiError(400, 'self_vote', 'You cannot vote for your own clip.');
    if (clip.visibility !== 'public') throw new ApiError(400, 'not_votable', 'Only public clips can be voted on.');
    if (q.get('SELECT 1 x FROM votes WHERE clip_id=? AND voter_id=?', clip.id, acct.id)) return { ok: true, voted: true, alreadyVoted: true };
    const watched = (q.get('SELECT COALESCE(MAX(watched_seconds),0) w FROM views WHERE clip_id=? AND viewer_key=?', clip.id, acct.id) as Row).w;
    if (watched < rules.minWatchedSeconds) throw new ApiError(403, 'watch_first', `Watch at least ${rules.minWatchedSeconds} seconds before voting.`);
    const t = now();
    const today = dayKey(t);
    const used = (q.get('SELECT COUNT(*) n FROM votes WHERE voter_id=? AND at>=? AND at<?', acct.id, dayStart(today), dayStart(today) + DAY) as Row).n;
    if (used >= rules.maxVotesPerVoterPerDay) throw new ApiError(429, 'vote_limit', `You can vote for up to ${rules.maxVotesPerVoterPerDay} clips per day.`);
    const input: VoteInput = { voterId: acct.id, clipId: clip.id, at: t, watchedSeconds: watched, voterAccountCreatedAt: acct.created_at, voterPublishedClips: (q.get(`SELECT COUNT(*) n FROM clips WHERE owner_id=? AND upload_state='ready'`, acct.id) as Row).n };
    let weight = voteWeight(input, t, rules);
    let reason: string | undefined = weight <= 0 ? 'account_too_new' : undefined;
    if (weight > 0 && (q.get('SELECT COUNT(*) n FROM votes WHERE clip_id=? AND at>? AND voided=0', clip.id, t - 3_600_000) as Row).n >= config.voteVelocityPerHour) { weight = 0; reason = 'velocity'; }
    q.run('INSERT INTO votes (clip_id, voter_id, at, watched_seconds, weight) VALUES (?,?,?,?,?)', clip.id, acct.id, t, watched, weight);
    c.res.statusCode = 201;
    return { ok: true, voted: true, counted: weight > 0, ...(reason ? { reason } : {}), votesLeftToday: rules.maxVotesPerVoterPerDay - used - 1 };
  });

  // ---------- Clip of the Day ----------
  function computeCommunity(day: string): CotdResult | undefined {
    const start = dayStart(day), end = start + DAY;
    const clips: CandidateClip[] = q.all(`SELECT c.* FROM clips c JOIN accounts a ON a.id=c.owner_id WHERE c.upload_state='ready' AND a.status='active' AND a.setup_done=1 AND c.published_at >= ? AND c.published_at < ?`, end - 2 * DAY, end)
      .map((r) => ({ id: r.id, ownerId: r.owner_id, publishedAt: r.published_at, visibility: r.visibility, moderation: r.cotd_blocked ? 'limited' : r.moderation }));
    const votes: VoteInput[] = q.all(`SELECT v.*, a.created_at acct_created, (SELECT COUNT(*) FROM clips x WHERE x.owner_id=v.voter_id AND x.upload_state='ready') pub
      FROM votes v JOIN accounts a ON a.id=v.voter_id WHERE a.status='active' AND v.voided=0 AND v.weight>0 AND v.at>=? AND v.at<?`, start, end)
      .map((r) => ({ voterId: r.voter_id, clipId: r.clip_id, at: r.at, watchedSeconds: r.watched_seconds, voterAccountCreatedAt: r.acct_created, voterPublishedClips: r.pub }));
    const net = new Map<string, number>();
    for (const r of q.all(`SELECT rx.clip_id, rx.kind FROM reactions rx JOIN accounts ra ON ra.id=rx.account_id JOIN clips cc ON cc.id=rx.clip_id
      WHERE ra.status='active' AND rx.account_id!=cc.owner_id AND rx.created_at>=? AND rx.created_at<?`, start, end)) net.set(r.clip_id, (net.get(r.clip_id) ?? 0) + ((REACTION_WEIGHTS as Record<string, number>)[r.kind] ?? 0));
    return rankClipOfDay(clips, votes, start, rules, net);
  }

  function writeCommunity(day: string) {
    const r = computeCommunity(day);
    q.run(`INSERT INTO cotd (day, community_clip_id, community_score, community_voters, frozen_at) VALUES (?,?,?,?,?)
      ON CONFLICT(day) DO UPDATE SET community_clip_id=excluded.community_clip_id, community_score=excluded.community_score, community_voters=excluded.community_voters, frozen_at=excluded.frozen_at`,
      day, r?.clipId ?? null, r?.score ?? null, r?.distinctVoters ?? null, now());
    return q.get('SELECT * FROM cotd WHERE day=?', day);
  }

  /** Freeze every finished UTC day that has votes but no frozen result (hourly sweep, and lazily when read). */
  function freezeThrough(lastDay: string) {
    const days = q.all(`SELECT DISTINCT date(at/1000,'unixepoch') d FROM votes WHERE date(at/1000,'unixepoch') <= ?`, lastDay);
    for (const { d } of days) if (!q.get('SELECT 1 x FROM cotd WHERE day=? AND frozen_at IS NOT NULL', d)) writeCommunity(d);
  }
  const lazyFreeze = () => freezeThrough(dayKey(now() - DAY));

  function cardOf(id: string | null | undefined, viewerId?: string): Row | null {
    if (!id) return null;
    const clip = viewable(q.get('SELECT * FROM clips WHERE id=?', id), viewerId);
    return clip && clip.visibility === 'public' && clip.moderation === 'approved' ? clipView(clip, viewerId) : null;
  }

  function cotdFor(day: string, viewerId?: string): Row {
    const row = q.get('SELECT * FROM cotd WHERE day=?', day);
    const today = dayKey(now());
    const closed = day < today;
    const community = closed ? cardOf(row?.community_clip_id, viewerId) : null; // community totals stay hidden until the day closes
    const staff = cardOf(row?.staff_clip_id, viewerId);
    const featured = staff ?? community;
    return {
      day, closed, frozen: !!row?.frozen_at, pending: !closed,
      community: community && { clip: community, score: row?.community_score, voters: row?.community_voters },
      staff: staff && { clip: staff },
      featured, source: staff ? 'staff' : community ? 'community' : undefined,
    };
  }

  function cotdCurrent(viewerId?: string): Row {
    lazyFreeze();
    const today = dayKey(now());
    const t = cotdFor(today, viewerId);
    if (t.featured) return t;
    for (const r of q.all('SELECT day FROM cotd WHERE day < ? ORDER BY day DESC LIMIT 14', today)) {
      const d = cotdFor(r.day, viewerId);
      if (d.featured) return d;
    }
    return { ...t, featured: null };
  }

  function cotdArchive(cursor: string | undefined, viewerId?: string) {
    lazyFreeze();
    if (cursor && !/^\d{4}-\d{2}-\d{2}$/.test(cursor)) throw new ApiError(400, 'bad_cursor', 'Invalid cursor.');
    const today = dayKey(now());
    const rows = q.all(`SELECT day FROM cotd WHERE day < ? ${cursor ? 'AND day < ?' : ''} AND (community_clip_id IS NOT NULL OR staff_clip_id IS NOT NULL) ORDER BY day DESC LIMIT ?`, today, ...(cursor ? [cursor] : []), 31);
    const page = rows.slice(0, 30);
    return { days: page.map((r) => cotdFor(r.day, viewerId)).filter((d) => d.featured), nextCursor: rows.length > 30 ? page[page.length - 1].day : undefined };
  }

  add('GET', '/v1/cotd', 'optional', (c) => {
    const day = c.url.searchParams.get('day');
    if (day === null) return cotdCurrent(c.account?.id);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(dayStart(day))) throw new ApiError(400, 'bad_day', 'day must be YYYY-MM-DD.');
    lazyFreeze();
    return cotdFor(day, c.account?.id);
  });
  add('GET', '/v1/cotd/archive', 'optional', (c) => cotdArchive(c.url.searchParams.get('cursor') ?? undefined, c.account?.id));

  function setStaffPick(day: string, clipId: string | null, actor: string) {
    if (clipId !== null) {
      const clip = q.get(`SELECT c.*, a.status astatus FROM clips c JOIN accounts a ON a.id=c.owner_id WHERE c.id=?`, clipId);
      if (!clip || !isFeedEligible({ visibility: clip.visibility, moderation: clip.moderation, ownerSuspended: clip.astatus !== 'active' }) || clip.upload_state !== 'ready') throw new ApiError(400, 'not_eligible', 'Only a live public clip can be the staff pick.');
    }
    q.run(`INSERT INTO cotd (day, staff_clip_id, staff_by, staff_at) VALUES (?,?,?,?) ON CONFLICT(day) DO UPDATE SET staff_clip_id=excluded.staff_clip_id, staff_by=excluded.staff_by, staff_at=excluded.staff_at`, day, clipId, actor, now());
    c0.audit(actor, 'cotd', day, clipId ? 'staff-pick' : 'staff-pick-clear', clipId ?? undefined);
  }
  const recomputeDay = (day: string) => (day < dayKey(now()) ? writeCommunity(day) : undefined);

  // ---------- leaderboards ----------
  function leaderboard(o: Parameters<Social['leaderboard']>[0]): Row {
    const since = o.scope === 'all' ? 0 : now() - (o.scope === 'day' ? DAY : 7 * DAY);
    const bf = blockFilter('c.owner_id', o.viewerId);
    const rows = q.all(`SELECT c.*,
      (SELECT COUNT(*) FROM votes v WHERE v.clip_id=c.id AND v.voided=0 AND v.weight>0 AND v.at>=?) votes,
      (SELECT COUNT(DISTINCT viewer_key) FROM views w WHERE w.clip_id=c.id AND w.at>=?) uviews,
      ${reactionNetSql('c.id', 'c.owner_id')} rnet
      FROM clips c JOIN accounts a ON a.id=c.owner_id WHERE ${eligible} ${o.hero ? 'AND c.hero = ? COLLATE NOCASE' : ''} ${bf.sql}`, since, since, since, ...(o.hero ? [o.hero] : []), ...bf.params);
    const byId = new Map(rows.map((r) => [r.id, r]));
    const ranked = rankClipLeaderboard(rows.map((r) => ({ clipId: r.id, hero: r.hero ?? undefined, votes: r.votes, uniqueViews: r.uviews, reactionNet: r.rnet })), o.by, undefined, 100000)
      .filter((r) => leaderboardScore(r, o.by) > 0)
      .slice(0, Math.min(50, o.limit ?? PAGE));
    return {
      scope: o.scope, by: o.by, hero: o.hero, note: LEADERBOARD_NOTE,
      rows: ranked.map((r, i) => ({ rank: i + 1, votes: r.votes, views: r.uniqueViews, score: Math.round(leaderboardScore(r, o.by) * 100) / 100, clip: clipView(byId.get(r.clipId)!, o.viewerId) })),
    };
  }

  add('GET', '/v1/leaderboards/clips', 'optional', (c) => {
    const scope = (c.url.searchParams.get('scope') ?? 'week') as LeaderboardScope;
    const by = c.url.searchParams.get('by') ?? 'votes';
    if (!LEADERBOARD_SCOPES.includes(scope)) throw new ApiError(400, 'bad_scope', 'scope must be day, week or all.');
    if (by !== 'votes' && by !== 'views') throw new ApiError(400, 'bad_by', 'by must be votes or views.');
    return leaderboard({ scope, by, hero: heroParam(c.url.searchParams.get('hero')), limit: Number(c.url.searchParams.get('limit')) || undefined, viewerId: c.account?.id });
  });

  /** Vote-velocity alert (design §3.2): many votes on one clip from accounts created within an hour of each other. */
  function velocityFlags(): Row[] {
    const out: Row[] = [];
    for (const r of q.all(`SELECT v.clip_id, a.created_at ac FROM votes v JOIN accounts a ON a.id=v.voter_id WHERE v.at > ? AND v.voided=0 ORDER BY v.clip_id, a.created_at`, now() - DAY)) {
      let g = out.find((x) => x.clipId === r.clip_id);
      if (!g) { g = { clipId: r.clip_id, created: [] as number[] }; out.push(g); }
      g.created.push(r.ac);
    }
    return out.map((g) => {
      const cr = g.created as number[];
      let best = 0, lo = 0;
      for (let hi = 0; hi < cr.length; hi++) { while (cr[hi] - cr[lo] > 3_600_000) lo++; best = Math.max(best, hi - lo + 1); }
      return { clipId: g.clipId, votes24h: cr.length, newAccountCluster: best };
    }).filter((f) => f.newAccountCluster >= 10);
  }

  return { feed, heroes, cotdFor, cotdCurrent, cotdArchive, leaderboard, freezeThrough, recomputeDay, setStaffPick, recordAnonView, comments, velocityFlags };
}
