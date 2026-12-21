/** SixStack community API (Phase A: accounts, publish/delete, feed, engagement, Clip of the Day, leaderboards, moderation). */
import crypto from 'node:crypto';
import http from 'node:http';
import { isIP } from 'node:net';
import { CONSENT_TEXT_VERSION, MAX_BIO_LENGTH, MAX_TITLE_LENGTH, MIN_AGE, SIGN_IN_ERRORS, TERMS_VERSION, canChangeVisibility, validateDisplayName, validateGameUsername, validatePublishRequest, type ClipVisibility, type PublishClipRequest, type ReportReason } from '../../src/shared/community';
import { registerAdmin } from './admin';
import { registerBetaUpdates } from './beta-updates';
import type { ServerConfig } from './config';
import type { Db } from './db';
import { ApiError, DAY, dayKey, newId, sha, type AppCtx, type AuthMode, type Ctx, type Handler, type Row } from './kit';
import { probeMp4 } from './mp4';
import type { OAuthProvider } from './oauth';
import { renderMessagePage, renderPolicyPage } from './page';
import { registerPages } from './pages';
import { registerSocial } from './social';
import { Storage, TooLarge } from './storage';
import { ffmpegThumbnailer, placeholderSvg, type Thumbnailer } from './thumb';

export { ApiError };

export interface Deps {
  config: ServerConfig;
  db: Db;
  storage: Storage;
  providers: OAuthProvider[];
  now?: () => number;
  thumbnailer?: Thumbnailer;
}

interface Route { method: string; re: RegExp; auth: AuthMode; handler: Handler }

const MAX_THUMB_BYTES = 1_000_000;
const REPORT_REASONS: ReportReason[] = ['spam', 'harassment', 'cheating', 'copyright', 'nsfw', 'doxxing', 'other'];
const LOOPBACK = /^http:\/\/(127\.0\.0\.1|localhost|\[::1\]):\d{2,5}(\/[\w\-./]*)?$/;
const SETUP_OK = /^\/v1\/(me|me\/setup|me\/name-available|auth\/session)$/;
export const ADMIN_COOKIE = 'sixstack_admin';

// Trust only the last value appended by our local proxy. Earlier entries can come from the caller.
export function proxyAddress(peer = '', forwarded?: string): string {
  if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(peer)) return peer;
  const ip = forwarded?.split(',').pop()?.trim();
  return ip && isIP(ip) ? ip : peer;
}

export function createApp(deps: Deps) {
  const { config, db, storage, providers } = deps;
  const now = deps.now ?? Date.now;
  const thumbnailer = deps.thumbnailer ?? ffmpegThumbnailer(config.ffmpegPath);
  const routes: Route[] = [];
  const buckets = new Map<string, { n: number; reset: number }>();

  const q: AppCtx['q'] = {
    get: (sql, ...a) => db.prepare(sql).get(...a) as Row | undefined,
    all: (sql, ...a) => db.prepare(sql).all(...a) as Row[],
    run: (sql, ...a) => db.prepare(sql).run(...a),
  };
  const audit = (actor: string | null, type: string, target: string, action: string, reason?: string) =>
    void q.run('INSERT INTO mod_actions (id, actor_id, target_type, target_id, action, reason, at) VALUES (?,?,?,?,?,?,?)', newId(), actor, type, target, action, reason ?? null, now());

  const add: AppCtx['add'] = (method, path, auth, handler) =>
    void routes.push({ method, re: new RegExp('^' + path.replace(/:\w+/g, '([^/]+)') + '$'), auth, handler });

  // ---------- helpers ----------
  const limit: AppCtx['limit'] = (key, max, windowMs) => {
    const t = now();
    const b = buckets.get(key);
    if (!b || b.reset <= t) { buckets.set(key, { n: 1, reset: t + windowMs }); return; }
    if (++b.n > max) throw new ApiError(429, 'rate_limited', 'Too many requests. Try again shortly.');
  };

  const readJson: AppCtx['readJson'] = async (req, max = 64 * 1024) => {
    const chunks: Buffer[] = []; let size = 0;
    for await (const c of req) { size += (c as Buffer).length; if (size > max) throw new ApiError(413, 'too_large', 'Request body too large.'); chunks.push(c as Buffer); }
    if (!size) return {};
    try {
      const v = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (!v || typeof v !== 'object' || Array.isArray(v)) throw 0;
      return v;
    } catch { throw new ApiError(400, 'bad_json', 'Body must be a JSON object.'); }
  };

  /** Reject unknown fields: the upload API has no field for roster uids, other players' names or match ids. */
  const exact: AppCtx['exact'] = (body, allowed, required = []) => {
    const extra = Object.keys(body).filter((k) => !allowed.includes(k));
    if (extra.length) throw new ApiError(400, 'unknown_field', `Unknown field: ${extra[0]}`);
    for (const k of required) if (body[k] === undefined) throw new ApiError(400, 'missing_field', `Missing field: ${k}`);
  };

  const str: AppCtx['str'] = (v, name, max, min = 0) => {
    if (typeof v !== 'string' || v.length > max || v.trim().length < min) throw new ApiError(400, 'bad_field', `${name} is invalid.`);
    return v;
  };

  function sessionAccount(token: string | undefined): Row | undefined {
    if (!token) return undefined;
    const s = q.get('SELECT * FROM sessions WHERE token_hash = ?', sha(token));
    if (!s) return undefined;
    if (s.expires_at <= now()) { q.run('DELETE FROM sessions WHERE token_hash = ?', s.token_hash); return undefined; }
    const a = q.get('SELECT * FROM accounts WHERE id = ?', s.account_id);
    if (!a || a.status !== 'active' || !matches(config.allowList, a.provider, a.subject, a.email)) return undefined;
    // Restarting after an invitation or staff change also restricts outstanding 30-day tokens.
    if (a.role === 'staff' && !matches(config.admins, a.provider, a.subject, a.email)) a.role = 'user';
    return a;
  }

  const blockedEitherWay = (viewerId: string | undefined, ownerId: string) =>
    !!viewerId && !!q.get('SELECT 1 x FROM blocks WHERE (blocker_id=? AND blocked_id=?) OR (blocker_id=? AND blocked_id=?)', viewerId, ownerId, ownerId, viewerId);

  const blockFilter: AppCtx['blockFilter'] = (col, viewerId) => viewerId
    ? { sql: `AND ${col} NOT IN (SELECT blocked_id FROM blocks WHERE blocker_id=? UNION SELECT blocker_id FROM blocks WHERE blocked_id=?)`, params: [viewerId, viewerId] }
    : { sql: '', params: [] };

  /** The single visibility rule: private, pending, limited, removed, deleted, suspended-owner and blocked clips are 404 to everyone else. */
  const viewable: AppCtx['viewable'] = (clip, viewerId) => {
    if (!clip) return undefined;
    if (viewerId && clip.owner_id === viewerId) return clip.upload_state === 'deleted' && clip.moderation !== 'removed' ? undefined : clip;
    if (clip.upload_state !== 'ready' || clip.moderation !== 'approved' || clip.visibility === 'private') return undefined;
    const owner = q.get('SELECT status,setup_done FROM accounts WHERE id = ?', clip.owner_id);
    if (!owner || !owner.setup_done || owner.status !== 'active') return undefined;
    if (blockedEitherWay(viewerId, clip.owner_id)) return undefined;
    return clip;
  };

  const ownerName: AppCtx['ownerName'] = (id) => (q.get('SELECT display_name FROM accounts WHERE id = ? AND setup_done=1', id)?.display_name as string | undefined) ?? 'deleted account';

  function mediaUrl(clip: Row, scope: 'pub' | 'own'): string {
    const exp = now() + config.signedUrlTtlMs;
    return `${config.publicBaseUrl}/media/${clip.id}?scope=${scope}&exp=${exp}&sig=${storage.sign('GET', scope, clip.id, exp)}`;
  }
  function thumbUrl(clip: Row, scope: 'pub' | 'own'): string {
    const exp = now() + config.signedUrlTtlMs;
    return `${config.publicBaseUrl}/thumb/${clip.id}?scope=${scope}&exp=${exp}&sig=${storage.sign('GET', scope + 't', clip.id, exp)}`;
  }

  function clipStats(clip: Row, viewerId?: string) {
    const rx: Record<string, number> = { hype: 0, gg: 0, l: 0 };
    for (const r of q.all('SELECT kind, COUNT(*) n FROM reactions WHERE clip_id=? GROUP BY kind', clip.id)) rx[r.kind] = r.n;
    return {
      views: q.get('SELECT COUNT(DISTINCT viewer_key) n FROM views WHERE clip_id=?', clip.id)!.n,
      votes: q.get('SELECT COUNT(*) n FROM votes WHERE clip_id=? AND voided=0 AND weight>0', clip.id)!.n,
      comments: q.get('SELECT COUNT(*) n FROM comments WHERE clip_id=?', clip.id)!.n,
      likes: q.get('SELECT COUNT(*) n FROM likes WHERE clip_id=?', clip.id)!.n,
      reactions: rx,
      ...(viewerId ? { viewer: { reaction: q.get('SELECT kind FROM reactions WHERE clip_id=? AND account_id=?', clip.id, viewerId)?.kind as string | undefined, voted: !!q.get('SELECT 1 x FROM votes WHERE clip_id=? AND voter_id=?', clip.id, viewerId), liked: !!q.get('SELECT 1 x FROM likes WHERE clip_id=? AND account_id=?', clip.id, viewerId) } } : {}),
    };
  }

  const clipView: AppCtx['clipView'] = (clip, viewerId) => {
    const mine = viewerId === clip.owner_id;
    const live = clip.upload_state === 'ready' && clip.moderation !== 'removed';
    return {
      id: clip.id, title: clip.title, hero: clip.hero ?? undefined, finals: clip.finals ?? undefined, assists: clip.assists ?? undefined, visibility: clip.visibility, durationMs: clip.duration_ms ?? undefined,
      owner: { id: clip.owner_id, displayName: ownerName(clip.owner_id) },
      createdAt: clip.created_at, publishedAt: clip.published_at ?? undefined,
      pageUrl: `${config.publicBaseUrl}/c/${clip.id}`,
      commentsEnabled: !clip.comments_off,
      hasThumb: !!clip.thumb_key,
      ...(live ? { mediaUrl: mediaUrl(clip, mine ? 'own' : 'pub'), thumbUrl: thumbUrl(clip, mine ? 'own' : 'pub'), stats: clipStats(clip, viewerId) } : {}),
      ...(mine ? { moderation: clip.moderation, moderationReason: clip.moderation_reason ?? undefined, uploadState: clip.upload_state, sizeBytes: clip.size_bytes, localClipId: clip.local_clip_id } : {}),
    };
  };

  function accountView(a: Row) {
    return {
      id: a.id, displayName: a.display_name, bio: a.bio, role: a.role, provider: a.provider, email: a.email ?? undefined, createdAt: a.created_at,
      setupDone: !!a.setup_done, gameUsername: a.game_username ?? undefined,
      ...(a.delete_after ? { deletionScheduledFor: a.delete_after } : {}),
    };
  }

  function validName(name: unknown): string {
    const problem = validateDisplayName(name);
    if (problem) throw new ApiError(400, 'bad_name', problem);
    return (name as string).trim();
  }

  const matches = (list: string[], provider: string, subject: string, email?: string) =>
    list.includes(`${provider}:${subject}`.toLowerCase()) || (!!email && list.includes(email.toLowerCase()));

  /** Hard-purge a clip's stored copy, thumbnail, engagement and metadata (keeps a blank tombstone row for reports and idempotency). */
  const purgeClip: AppCtx['purgeClip'] = (id, how = {}) => {
    const c = q.get('SELECT * FROM clips WHERE id = ?', id);
    if (!c) return;
    if (c.storage_key) storage.delete(c.storage_key);
    if (c.thumb_key) storage.deleteThumb(c.thumb_key);
    for (const t of ['comments', 'reactions', 'likes', 'votes', 'views']) q.run(`DELETE FROM ${t} WHERE clip_id=?`, id);
    q.run(`UPDATE clips SET upload_state='deleted', storage_key=NULL, thumb_key=NULL, deleted_at=?, visibility='private', ${how.removed ? 'moderation=\'removed\', moderation_reason=?' : 'title=\'\', hero=NULL, local_clip_id=\'\''} WHERE id=?`,
      ...[now(), ...(how.removed ? [how.removed] : []), id]);
  };

  const usage = (ownerId: string) => q.get(`SELECT COALESCE(SUM(size_bytes),0) bytes, COUNT(*) n FROM clips WHERE owner_id=? AND upload_state IN ('pending','ready')`, ownerId)!;

  const SECURITY_HEADERS = { 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'cache-control': 'no-store' };
  const htmlOut: AppCtx['htmlOut'] = (res, status, body, extra = {}) => {
    res.writeHead(status, {
      'content-type': 'text/html; charset=utf-8', ...SECURITY_HEADERS,
      'content-security-policy': "default-src 'none'; media-src 'self'; img-src 'self' data:; style-src 'unsafe-inline'; script-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
      ...extra,
    }).end(body);
  };

  const clientIp: AppCtx['clientIp'] = (req) => proxyAddress(req.socket.remoteAddress, String(req.headers['x-forwarded-for'] ?? ''));

  const ctx: AppCtx = {
    clientIp,
    config, db, storage, now, q, add, limit, readJson, exact, str, audit, viewable, clipView, ownerName, purgeClip, htmlOut, blockFilter,
    rules: { minVoterAccountAgeMs: config.minVoterAccountDays * DAY, minWatchedSeconds: 5, maxVotesPerVoterPerDay: config.maxVotesPerVoterPerDay, minDistinctVoters: config.cotdMinVoters, fullWeightAccountAgeMs: Math.max(14, config.minVoterAccountDays) * DAY },
  };

  // ---------- health ----------
  add('GET', '/health', 'none', () => ({ ok: true, schema: (q.get('PRAGMA user_version') as Row).user_version }));
  add('GET', '/v1/providers', 'none', () => ({
    providers: providers.map((p) => p.id),
    info: {
      publicDiscovery: config.publicDiscovery,
      termsUrl: `${config.publicBaseUrl}/terms`, privacyUrl: `${config.publicBaseUrl}/privacy`, termsVersion: TERMS_VERSION, minAge: MIN_AGE,
      limits: { maxClipSeconds: config.maxClipSeconds, perUserBytes: config.quotaBytes, totalBytes: config.totalQuotaBytes, deletionGraceDays: config.deletionGraceDays },
    },
  }));

  // ---------- auth ----------
  add('POST', '/v1/auth/start', 'none', async (c) => {
    const b = await readJson(c.req);
    exact(b, ['provider', 'challenge', 'clientRedirect'], ['provider', 'challenge', 'clientRedirect']);
    const provider = providers.find((p) => p.id === b.provider);
    if (!provider) throw new ApiError(400, 'unknown_provider', 'That sign-in provider is not available on this server.');
    if (typeof b.challenge !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(b.challenge)) throw new ApiError(400, 'bad_challenge', 'Invalid challenge.');
    if (typeof b.clientRedirect !== 'string' || !LOOPBACK.test(b.clientRedirect)) throw new ApiError(400, 'bad_redirect', 'Redirect must be a loopback address.');
    const state = newId(24);
    q.run('INSERT INTO oauth_states (state, provider, challenge, client_redirect, expires_at) VALUES (?,?,?,?,?)', state, provider.id, b.challenge, b.clientRedirect, now() + 10 * 60_000);
    return { state, url: provider.authorizeUrl({ state, redirectUri: `${config.publicBaseUrl}/v1/auth/callback` }) };
  });

  /** Browser sign-in for the staff web console: same OAuth, but ends in an HttpOnly cookie instead of a loopback ticket. */
  add('GET', '/admin/login', 'none', (c) => {
    const provider = providers.find((p) => p.id === (c.url.searchParams.get('provider') ?? providers[0]?.id));
    if (!provider) return htmlOut(c.res, 400, renderMessagePage('Sign-in unavailable', 'No sign-in provider is configured on this server.'));
    const state = newId(24);
    q.run('INSERT INTO oauth_states (state, provider, challenge, client_redirect, expires_at) VALUES (?,?,?,?,?)', state, provider.id, 'admin', 'admin', now() + 10 * 60_000);
    c.res.writeHead(302, { location: provider.authorizeUrl({ state, redirectUri: `${config.publicBaseUrl}/v1/auth/callback` }), 'cache-control': 'no-store' }).end();
  });

  add('GET', '/v1/auth/callback', 'none', async (c) => {
    const state = c.url.searchParams.get('state') ?? '';
    const code = c.url.searchParams.get('code') ?? '';
    const st = q.get('SELECT * FROM oauth_states WHERE state = ?', state);
    if (st) q.run('DELETE FROM oauth_states WHERE state = ?', state); // single use
    const valid = !!st && st.expires_at > now();
    const isAdmin = valid && st!.client_redirect === 'admin';
    // Desktop sign-ins go back to the app's loopback page with an error code so it can say what happened at once.
    const fail = (kind: keyof typeof SIGN_IN_ERRORS) => {
      if (valid && !isAdmin) { const d = new URL(st!.client_redirect); d.searchParams.set('error', kind); return void c.res.writeHead(302, { location: d.toString(), 'cache-control': 'no-store' }).end(); }
      htmlOut(c.res, 400, renderMessagePage('Sign-in failed', SIGN_IN_ERRORS[kind], { kind: 'error', next: isAdmin ? 'Go back to the console and try again.' : 'Return to SixStack and start again.' }));
    };
    if (!valid) return fail('expired');
    const provider = providers.find((p) => p.id === st!.provider)!;
    if (!code || c.url.searchParams.get('error')) return fail('cancelled');
    let ident;
    try { ident = await provider.exchange({ code, redirectUri: `${config.publicBaseUrl}/v1/auth/callback` }); }
    catch { return fail('provider'); }
    if (!matches(config.allowList, provider.id, ident.subject, ident.email)) return fail('not_allowed');
    let acct = q.get('SELECT * FROM accounts WHERE provider=? AND subject=?', provider.id, ident.subject);
    const role = matches(config.admins, provider.id, ident.subject, ident.email) ? 'staff' : 'user';
    if (isAdmin && role !== 'staff') return fail('not_allowed');
    if (acct?.status === 'pending_deletion' && acct.delete_after <= now()) {
      finalizeDeletions();
      acct = undefined;
    }
    if (!acct) {
      // No public name or game username until the person chooses one and explicitly accepts the terms.
      const id = newId();
      q.run('INSERT INTO accounts (id, provider, subject, email, created_at, role) VALUES (?,?,?,?,?,?)', id, provider.id, ident.subject, ident.email ?? null, now(), role);
      acct = q.get('SELECT * FROM accounts WHERE id=?', id)!;
    } else q.run('UPDATE accounts SET role=?, email=? WHERE id=?', role, ident.email ?? null, acct.id);
    if (acct.status === 'suspended') return fail('suspended');
    let restored = 0;
    if (acct.status === 'pending_deletion') { // signing in again inside the grace period cancels the deletion
      q.run(`UPDATE accounts SET status='active', delete_after=NULL WHERE id=?`, acct.id);
      audit(acct.id, 'account', acct.id, 'deletion-cancelled');
      restored = 1;
    } else if (acct.status !== 'active') return fail('suspended');
    if (isAdmin) {
      const token = newId(32);
      q.run('INSERT INTO sessions (token_hash, account_id, created_at, expires_at) VALUES (?,?,?,?)', sha(token), acct.id, now(), now() + 12 * 3_600_000);
      return void c.res.writeHead(302, { location: '/admin', 'cache-control': 'no-store', 'set-cookie': `${ADMIN_COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${12 * 3600}${config.publicBaseUrl.startsWith('https:') ? '; Secure' : ''}` }).end();
    }
    const ticket = newId(24);
    q.run('INSERT INTO login_tickets (ticket_hash, account_id, challenge, expires_at, restored) VALUES (?,?,?,?,?)', sha(ticket), acct.id, st!.challenge, now() + 2 * 60_000, restored);
    const dest = new URL(st!.client_redirect);
    dest.searchParams.set('ticket', ticket);
    c.res.writeHead(302, { location: dest.toString(), 'cache-control': 'no-store' }).end();
  });

  add('POST', '/v1/auth/token', 'none', async (c) => {
    const b = await readJson(c.req);
    exact(b, ['ticket', 'verifier'], ['ticket', 'verifier']);
    const t = q.get('SELECT * FROM login_tickets WHERE ticket_hash = ?', sha(str(b.ticket, 'ticket', 200)));
    if (t) q.run('DELETE FROM login_tickets WHERE ticket_hash = ?', t.ticket_hash); // single use
    const verifierHash = crypto.createHash('sha256').update(str(b.verifier, 'verifier', 200)).digest('base64url');
    if (!t || t.expires_at <= now() || t.challenge !== verifierHash) throw new ApiError(401, 'bad_ticket', 'Sign-in could not be completed. Try again.');
    const account = q.get('SELECT * FROM accounts WHERE id=?', t.account_id);
    if (!account || account.status !== 'active' || !matches(config.allowList, account.provider, account.subject, account.email)) throw new ApiError(403, 'not_allowed', SIGN_IN_ERRORS.not_allowed);
    const token = newId(32);
    const expiresAt = now() + config.sessionTtlMs;
    q.run('INSERT INTO sessions (token_hash, account_id, created_at, expires_at) VALUES (?,?,?,?)', sha(token), t.account_id, now(), expiresAt);
    return { token, expiresAt, restored: !!t.restored, account: accountView(account) };
  });

  add('DELETE', '/v1/auth/session', 'user', (c) => { q.run('DELETE FROM sessions WHERE token_hash=?', sha(c.token!)); return { ok: true }; });

  // ---------- me ----------
  add('GET', '/v1/me', 'user', (c) => accountView(c.account!));

  add('GET', '/v1/me/name-available', 'user', (c) => {
    const name = c.url.searchParams.get('name') ?? '';
    const problem = validateDisplayName(name);
    if (problem) return { available: false, problem };
    const taken = q.get('SELECT id FROM accounts WHERE display_name_ci = ? AND id != ?', name.trim().toLowerCase(), c.account!.id);
    return taken ? { available: false, problem: 'That display name is taken.' } : { available: true };
  });

  /** First-time account creation: the step after OAuth. Nothing else works until it is done. */
  add('POST', '/v1/me/setup', 'user', async (c) => {
    if (c.account!.setup_done) throw new ApiError(409, 'already_setup', 'Your account is already set up.');
    const b = await readJson(c.req);
    exact(b, ['displayName', 'gameUsername', 'ageConfirmed', 'acceptTerms', 'acceptPrivacy', 'termsVersion'], ['displayName', 'ageConfirmed', 'acceptTerms', 'acceptPrivacy', 'termsVersion']);
    const name = validName(b.displayName);
    if (q.get('SELECT id FROM accounts WHERE display_name_ci = ? AND id != ?', name.toLowerCase(), c.account!.id)) throw new ApiError(409, 'name_taken', 'That display name is taken.');
    const gp = validateGameUsername(b.gameUsername);
    if (gp) throw new ApiError(400, 'bad_game_username', gp);
    if (b.ageConfirmed !== true) throw new ApiError(400, 'age_required', `You must be ${MIN_AGE} or older to create an account.`);
    if (b.acceptTerms !== true || b.acceptPrivacy !== true || b.termsVersion !== TERMS_VERSION) throw new ApiError(400, 'terms_required', 'Accept the Terms and Privacy summary to continue.');
    const game = typeof b.gameUsername === 'string' && b.gameUsername.trim() ? b.gameUsername.trim() : null;
    q.run('UPDATE accounts SET display_name=?, display_name_ci=?, game_username=?, setup_done=1, terms_version=?, age_confirmed_at=? WHERE id=?', name, name.toLowerCase(), game, TERMS_VERSION, now(), c.account!.id);
    for (const kind of ['terms', 'privacy']) q.run('INSERT INTO consents (id, account_id, clip_id, kind, text_version, accepted_at) VALUES (?,?,?,?,?,?)', newId(), c.account!.id, null, kind, TERMS_VERSION, now());
    c.res.statusCode = 201;
    return accountView(q.get('SELECT * FROM accounts WHERE id=?', c.account!.id)!);
  });

  add('PATCH', '/v1/me', 'user', async (c) => {
    const b = await readJson(c.req);
    exact(b, ['displayName', 'bio', 'gameUsername']);
    if (b.displayName !== undefined) {
      limit(`rename:${c.account!.id}`, 5, DAY);
      const name = validName(b.displayName);
      const taken = q.get('SELECT id FROM accounts WHERE display_name_ci = ? AND id != ?', name.toLowerCase(), c.account!.id);
      if (taken) throw new ApiError(409, 'name_taken', 'That display name is taken.');
      q.run('UPDATE accounts SET display_name=?, display_name_ci=? WHERE id=?', name, name.toLowerCase(), c.account!.id);
    }
    if (b.bio !== undefined) q.run('UPDATE accounts SET bio=? WHERE id=?', str(b.bio, 'bio', MAX_BIO_LENGTH).replace(/[\u0000-\u001f\u007f]/g, ' '), c.account!.id);
    if (b.gameUsername !== undefined) {
      const gp = validateGameUsername(b.gameUsername);
      if (gp) throw new ApiError(400, 'bad_game_username', gp);
      q.run('UPDATE accounts SET game_username=? WHERE id=?', typeof b.gameUsername === 'string' && b.gameUsername.trim() ? b.gameUsername.trim() : null, c.account!.id);
    }
    return accountView(q.get('SELECT * FROM accounts WHERE id=?', c.account!.id)!);
  });

  /** Schedules deletion: the account and its clips disappear at once; signing in within the grace period undoes it. */
  add('DELETE', '/v1/me', 'user', (c) => {
    const id = c.account!.id;
    const deleteAfter = now() + config.deletionGraceDays * DAY;
    q.run(`UPDATE accounts SET status='pending_deletion', delete_after=? WHERE id=?`, deleteAfter, id);
    q.run('DELETE FROM sessions WHERE account_id=?', id);
    audit(null, 'account', id, 'self-delete-scheduled');
    return { ok: true, deleteAfter, graceDays: config.deletionGraceDays };
  });

  /** Final deletion after the grace period: removes everything the account made and tombstones the row. */
  function finalizeDeletions() {
    let n = 0;
    for (const a of q.all(`SELECT id FROM accounts WHERE status='pending_deletion' AND delete_after <= ?`, now())) {
      const id = a.id;
      for (const clip of q.all('SELECT id FROM clips WHERE owner_id=?', id)) purgeClip(clip.id);
      q.run('DELETE FROM comments WHERE account_id=?', id);
      q.run('DELETE FROM reactions WHERE account_id=?', id);
      q.run('DELETE FROM likes WHERE account_id=?', id);
      q.run('DELETE FROM votes WHERE voter_id=?', id);
      q.run('DELETE FROM views WHERE viewer_key=?', id);
      q.run('DELETE FROM sessions WHERE account_id=?', id);
      q.run('DELETE FROM login_tickets WHERE account_id=?', id);
      q.run('DELETE FROM blocks WHERE blocker_id=? OR blocked_id=?', id, id);
      q.run('DELETE FROM reports WHERE reporter_id=?', id);
      q.run('DELETE FROM consents WHERE account_id=?', id);
      q.run('DELETE FROM idempotency WHERE account_id=?', id);
      q.run(`UPDATE accounts SET status='deleted', deleted_at=?, delete_after=NULL, provider=NULL, subject=NULL, email=NULL, display_name=NULL, display_name_ci=NULL, bio='', game_username=NULL, role='user' WHERE id=?`, now(), id);
      audit(null, 'account', id, 'self-delete');
      n++;
    }
    return n;
  }

  // ---------- clips ----------
  add('POST', '/v1/clips', 'user', async (c) => {
    const acct = c.account!;
    const key = c.req.headers['idempotency-key'];
    if (typeof key === 'string') {
      const prior = q.get('SELECT clip_id FROM idempotency WHERE account_id=? AND key=?', acct.id, key.slice(0, 100));
      const clip = prior && q.get('SELECT * FROM clips WHERE id=?', prior.clip_id);
      if (clip && clip.upload_state === 'pending') return { clip: clipView(clip, acct.id), upload: uploadInfo(clip) };
    }
    const b = await readJson(c.req);
    exact(b, ['clipId', 'title', 'hero', 'finals', 'assists', 'visibility', 'consent', 'sizeBytes'], ['clipId', 'title', 'visibility', 'consent', 'sizeBytes']);
    const consent = b.consent;
    if (!consent || typeof consent !== 'object' || Array.isArray(consent)) throw new ApiError(400, 'consent_required', 'Consent is required.');
    exact(consent, ['textVersion', 'acceptedAt', 'ownsContent', 'understandsNamesVisible']);
    if (b.visibility !== 'public' && b.visibility !== 'unlisted') throw new ApiError(400, 'bad_visibility', 'Visibility must be public or unlisted.');
    if (typeof b.clipId !== 'string' || b.clipId.length > 100 || typeof b.title !== 'string') throw new ApiError(400, 'bad_field', 'Invalid clip fields.');
    if (b.hero !== undefined && (typeof b.hero !== 'string' || !/^[A-Za-z0-9 .'&-]{1,40}$/.test(b.hero))) throw new ApiError(400, 'bad_hero', 'Invalid hero.');
    if (b.finals !== undefined && (!Number.isInteger(b.finals) || b.finals < 0 || b.finals > 99)) throw new ApiError(400, 'bad_finals', 'finals must be a whole number from 0 to 99.');
    if (b.assists !== undefined && (!Number.isInteger(b.assists) || b.assists < 0 || b.assists > 99)) throw new ApiError(400, 'bad_assists', 'assists must be a whole number from 0 to 99.');
    const req: PublishClipRequest = { clipId: b.clipId, title: b.title, hero: b.hero, visibility: b.visibility, consent: consent as PublishClipRequest['consent'] };
    const problem = validatePublishRequest(req);
    if (problem) throw new ApiError(400, 'consent_required', problem);
    const size = b.sizeBytes;
    if (!Number.isInteger(size) || size <= 0) throw new ApiError(400, 'bad_size', 'sizeBytes must be a positive integer.');
    if (size > config.maxClipBytes) throw new ApiError(413, 'clip_too_large', `Clips are limited to ${Math.round(config.maxClipBytes / 1048576)} MB.`);
    const u = usage(acct.id);
    if (u.n + 1 > config.quotaClips || u.bytes + size > config.quotaBytes) throw new ApiError(403, 'quota_exceeded', 'You have reached your hosting quota. Delete a shared clip to make room.');
    const total = (q.get(`SELECT COALESCE(SUM(size_bytes),0) bytes FROM clips WHERE upload_state IN ('pending','ready')`) as Row).bytes;
    if (total + size > config.totalQuotaBytes) throw new ApiError(507, 'server_full', 'The beta server has no room for more clips right now. Try again later.');
    if ((q.get(`SELECT COUNT(*) n FROM clips WHERE owner_id=? AND created_at > ?`, acct.id, now() - DAY) as Row).n >= config.uploadsPerDay) throw new ApiError(429, 'upload_limit', 'Daily upload limit reached.');
    const id = newId(10);
    const storageKey = newId(16);
    q.run(`INSERT INTO clips (id, owner_id, local_clip_id, title, hero, finals, assists, size_bytes, visibility, moderation, upload_state, storage_key, created_at) VALUES (?,?,?,?,?,?,?,?,?, 'pending','pending',?,?)`,
      id, acct.id, b.clipId, b.title.trim(), b.hero ?? null, b.finals ?? null, b.assists ?? null, size, b.visibility, storageKey, now());
    q.run('INSERT INTO consents (id, account_id, clip_id, kind, text_version, accepted_at) VALUES (?,?,?,?,?,?)', newId(), acct.id, id, 'publish', CONSENT_TEXT_VERSION, now());
    if (typeof key === 'string') q.run('INSERT OR REPLACE INTO idempotency (account_id, key, clip_id) VALUES (?,?,?)', acct.id, key.slice(0, 100), id);
    c.res.statusCode = 201;
    const clip = q.get('SELECT * FROM clips WHERE id=?', id)!;
    return { clip: clipView(clip, acct.id), upload: uploadInfo(clip) };
  });

  function uploadInfo(clip: Row) {
    const exp = now() + config.signedUrlTtlMs;
    return { method: 'PUT', url: `${config.publicBaseUrl}/v1/upload/${clip.id}?exp=${exp}&sig=${storage.sign('PUT', 'up', clip.id, exp)}`, expiresAt: exp, maxBytes: clip.size_bytes };
  }

  add('PUT', '/v1/upload/:id', 'none', async (c) => {
    const exp = Number(c.url.searchParams.get('exp'));
    const clip = q.get('SELECT * FROM clips WHERE id=?', c.params[0]);
    if (!clip || !storage.verify('PUT', 'up', clip.id, exp, c.url.searchParams.get('sig') ?? '', now())) throw new ApiError(403, 'bad_signature', 'Upload link is invalid or expired.');
    if (clip.upload_state !== 'pending') throw new ApiError(409, 'not_pending', 'This upload is not open.');
    if (!/^video\/mp4/.test(String(c.req.headers['content-type']))) throw new ApiError(415, 'bad_type', 'Only video/mp4 uploads are accepted.');
    const len = Number(c.req.headers['content-length']);
    if (!Number.isFinite(len) || len <= 0) throw new ApiError(411, 'length_required', 'Content-Length is required.');
    if (len > clip.size_bytes) throw new ApiError(413, 'clip_too_large', 'Upload is larger than declared.');
    try { await storage.put(clip.storage_key, c.req, clip.size_bytes); }
    catch (e) { throw e instanceof TooLarge ? new ApiError(413, 'clip_too_large', 'Upload is larger than declared.') : new ApiError(400, 'upload_failed', 'Upload failed.'); }
    c.res.statusCode = 204;
    return undefined;
  });

  /** The sharer's own cover (the app uploads the clip's .cover.jpg). Works while the upload is pending or after it is ready; replaces any earlier thumbnail. */
  add('PUT', '/v1/clips/:id/thumb', 'user', async (c) => {
    limit(`thumb:${c.account!.id}`, 120, 3_600_000);
    const clip = q.get('SELECT * FROM clips WHERE id=? AND owner_id=?', c.params[0], c.account!.id);
    if (!clip || (clip.upload_state !== 'pending' && clip.upload_state !== 'ready')) throw new ApiError(404, 'not_found', 'Clip not found.');
    if (!/^image\/jpeg/.test(String(c.req.headers['content-type']))) throw new ApiError(415, 'bad_type', 'Thumbnails must be image/jpeg.');
    const len = Number(c.req.headers['content-length']);
    if (!Number.isFinite(len) || len <= 0) throw new ApiError(411, 'length_required', 'Content-Length is required.');
    if (len > MAX_THUMB_BYTES) throw new ApiError(413, 'thumb_too_large', `Thumbnails are limited to ${MAX_THUMB_BYTES / 1024} KB.`);
    const chunks: Buffer[] = [];
    let got = 0;
    for await (const chunk of c.req) { got += (chunk as Buffer).length; if (got > MAX_THUMB_BYTES) throw new ApiError(413, 'thumb_too_large', `Thumbnails are limited to ${MAX_THUMB_BYTES / 1024} KB.`); chunks.push(chunk as Buffer); }
    const body = Buffer.concat(chunks);
    if (body.length < 4 || body[0] !== 0xff || body[1] !== 0xd8 || body[2] !== 0xff) throw new ApiError(400, 'bad_thumb', 'That is not a JPEG image.');
    const key = newId(16);
    storage.putThumb(key, body);
    const old = clip.thumb_key as string | null;
    q.run('UPDATE clips SET thumb_key=? WHERE id=?', key, clip.id);
    if (old) storage.deleteThumb(old);
    return clipView(q.get('SELECT * FROM clips WHERE id=?', clip.id)!, c.account!.id);
  });

  /** Best-effort server thumbnail; a clip is fully usable without one (a placeholder card is served). */
  async function makeThumb(clipId: string): Promise<void> {
    const clip = q.get('SELECT * FROM clips WHERE id=?', clipId);
    if (!clip || clip.upload_state !== 'ready' || !clip.storage_key || clip.thumb_key) return;
    const key = newId(16);
    const ok = await thumbnailer(storage.path(clip.storage_key), storage.thumbPath(key), clip.duration_ms ?? 0).catch(() => false);
    const still = q.get('SELECT upload_state, thumb_key FROM clips WHERE id=?', clipId);
    if (ok && storage.hasThumb(key) && still?.upload_state === 'ready' && !still.thumb_key) q.run('UPDATE clips SET thumb_key=? WHERE id=?', key, clipId);
    else storage.deleteThumb(key);
  }

  add('POST', '/v1/clips/:id/complete', 'user', async (c) => {
    const clip = q.get('SELECT * FROM clips WHERE id=? AND owner_id=?', c.params[0], c.account!.id);
    if (!clip || clip.upload_state !== 'pending') throw new ApiError(404, 'not_found', 'No pending upload with that id.');
    const reject = (code: string, msg: string, status = 422): never => { purgeClip(clip.id); throw new ApiError(status, code, msg); };
    const size = storage.size(clip.storage_key);
    if (size === undefined) throw new ApiError(409, 'no_upload', 'Nothing was uploaded for this clip yet.');
    if (size > config.maxClipBytes) reject('clip_too_large', 'File is too large.', 413);
    const info = probeMp4(storage.path(clip.storage_key));
    if ('error' in info) return reject('bad_media', info.error);
    if (info.durationMs > config.maxClipSeconds * 1000) return reject('clip_too_long', `Shared clips are limited to ${config.maxClipSeconds} seconds.`);
    // The uploading user approves their own post: no staff pre-approval. Takedown/removal remain staff powers.
    q.run(`UPDATE clips SET upload_state='ready', moderation='approved', duration_ms=?, size_bytes=?, published_at=? WHERE id=?`, info.durationMs, size, now(), clip.id);
    await makeThumb(clip.id);
    return { clip: clipView(q.get('SELECT * FROM clips WHERE id=?', clip.id)!, c.account!.id) };
  });

  add('GET', '/v1/me/clips', 'user', (c) => ({
    clips: q.all(`SELECT * FROM clips WHERE owner_id=? AND (upload_state!='deleted' OR moderation='removed') ORDER BY created_at DESC`, c.account!.id).map((r) => clipView(r, c.account!.id)),
    usage: { ...usage(c.account!.id), quotaBytes: config.quotaBytes, quotaClips: config.quotaClips },
  }));

  add('GET', '/v1/clips/:id', 'optional', (c) => {
    const clip = viewable(q.get('SELECT * FROM clips WHERE id=?', c.params[0]), c.account?.id);
    if (!clip) throw new ApiError(404, 'not_found', 'Clip not found.');
    return clipView(clip, c.account?.id);
  });

  add('PATCH', '/v1/clips/:id', 'user', async (c) => {
    const clip = q.get('SELECT * FROM clips WHERE id=? AND owner_id=?', c.params[0], c.account!.id);
    if (!clip || clip.upload_state !== 'ready') throw new ApiError(404, 'not_found', 'Clip not found.');
    const b = await readJson(c.req);
    exact(b, ['title', 'visibility', 'commentsEnabled']);
    if (b.title !== undefined) {
      const t = str(b.title, 'title', MAX_TITLE_LENGTH, 1).trim();
      if (/[\u0000-\u001f\u007f]/.test(t)) throw new ApiError(400, 'bad_field', 'title is invalid.');
      q.run('UPDATE clips SET title=? WHERE id=?', t, clip.id);
    }
    if (b.commentsEnabled !== undefined) {
      if (typeof b.commentsEnabled !== 'boolean') throw new ApiError(400, 'bad_field', 'commentsEnabled must be true or false.');
      q.run('UPDATE clips SET comments_off=? WHERE id=?', b.commentsEnabled ? 0 : 1, clip.id);
    }
    if (b.visibility !== undefined) {
      if (!['private', 'unlisted', 'public'].includes(b.visibility)) throw new ApiError(400, 'bad_visibility', 'Invalid visibility.');
      const to = b.visibility as ClipVisibility;
      if (to !== clip.visibility) {
        if (!canChangeVisibility(clip.visibility, to)) throw new ApiError(409, 'bad_transition', 'That change is not allowed.');
        if (to !== 'private' && clip.moderation !== 'approved') throw new ApiError(403, 'moderated', 'This clip was limited or removed and cannot be published.');
        q.run('UPDATE clips SET visibility=?, published_at=CASE WHEN ?!=\'private\' THEN COALESCE(published_at, ?) ELSE published_at END WHERE id=?', to, to, now(), clip.id);
      }
    }
    return clipView(q.get('SELECT * FROM clips WHERE id=?', clip.id)!, c.account!.id);
  });

  add('DELETE', '/v1/clips/:id', 'user', (c) => {
    const clip = q.get('SELECT * FROM clips WHERE id=? AND owner_id=?', c.params[0], c.account!.id);
    if (!clip || (clip.upload_state === 'deleted' && clip.moderation !== 'removed')) throw new ApiError(404, 'not_found', 'Clip not found.');
    purgeClip(clip.id, clip.moderation === 'removed' ? { removed: clip.moderation_reason ?? 'removed' } : {});
    return { ok: true };
  });

  // ---------- media + thumbnails ----------
  /** Signed-URL access check shared by video and thumbnail. Unpublish revokes live links at once. */
  function mediaClip(c: Ctx, sigScope: (s: string) => string) {
    const scope = c.url.searchParams.get('scope') ?? '';
    const exp = Number(c.url.searchParams.get('exp'));
    const clip = q.get('SELECT * FROM clips WHERE id=?', c.params[0]);
    if (!clip || (scope !== 'pub' && scope !== 'own') || !storage.verify('GET', sigScope(scope), clip.id, exp, c.url.searchParams.get('sig') ?? '', now())) throw new ApiError(404, 'not_found', 'Not found.');
    const live = clip.upload_state === 'ready' && clip.moderation !== 'removed' && clip.storage_key;
    const publicOk = clip.moderation === 'approved' && clip.visibility !== 'private';
    if (!live || !q.get(`SELECT 1 FROM accounts WHERE id=? AND status='active' AND setup_done=1`, clip.owner_id) || (scope === 'pub' && !publicOk)) throw new ApiError(404, 'not_found', 'Not found.');
    return clip;
  }

  add('GET', '/media/:id', 'none', (c) => {
    const clip = mediaClip(c, (s) => s);
    const size = storage.size(clip.storage_key);
    if (size === undefined) throw new ApiError(404, 'not_found', 'Not found.');
    const m = /^bytes=(\d*)-(\d*)$/.exec(String(c.req.headers.range ?? ''));
    let start = 0, end = size - 1, status = 200;
    if (m && (m[1] || m[2])) {
      if (m[1]) { start = Number(m[1]); if (m[2]) end = Math.min(end, Number(m[2])); } else { start = Math.max(0, size - Number(m[2])); }
      if (start > end || start >= size) { c.res.writeHead(416, { 'content-range': `bytes */${size}` }).end(); return undefined; }
      status = 206;
    }
    c.res.writeHead(status, {
      'content-type': 'video/mp4', 'accept-ranges': 'bytes', 'content-length': end - start + 1, 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff',
      ...(status === 206 ? { 'content-range': `bytes ${start}-${end}/${size}` } : {}),
    });
    storage.open(clip.storage_key, { start, end }).on('error', () => c.res.destroy()).pipe(c.res);
    return undefined;
  });

  add('GET', '/thumb/:id', 'none', (c) => {
    const clip = mediaClip(c, (s) => s + 't');
    const real = clip.thumb_key && storage.hasThumb(clip.thumb_key);
    const body = real ? storage.readThumb(clip.thumb_key) : Buffer.from(placeholderSvg(clip.title, clip.hero ?? undefined));
    c.res.writeHead(200, {
      'content-type': real ? 'image/jpeg' : 'image/svg+xml', 'content-length': body.length, 'cache-control': real ? 'private, max-age=300' : 'private, no-store', 'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
    }).end(body);
    return undefined;
  });

  // ---------- blocks and reports ----------
  add('PUT', '/v1/blocks/:accountId', 'user', (c) => {
    const target = q.get(`SELECT id FROM accounts WHERE id=? AND status='active'`, c.params[0]);
    if (!target || target.id === c.account!.id) throw new ApiError(400, 'bad_target', 'You cannot block that account.');
    q.run('INSERT OR IGNORE INTO blocks (blocker_id, blocked_id, created_at) VALUES (?,?,?)', c.account!.id, target.id, now());
    return { ok: true };
  });
  add('DELETE', '/v1/blocks/:accountId', 'user', (c) => { q.run('DELETE FROM blocks WHERE blocker_id=? AND blocked_id=?', c.account!.id, c.params[0]); return { ok: true }; });
  add('GET', '/v1/blocks', 'user', (c) => ({ blocked: q.all('SELECT b.blocked_id id, a.display_name displayName FROM blocks b LEFT JOIN accounts a ON a.id=b.blocked_id WHERE b.blocker_id=?', c.account!.id) }));

  add('POST', '/v1/reports', 'user', async (c) => {
    limit(`report:${c.account!.id}`, 10, 3_600_000);
    const b = await readJson(c.req);
    exact(b, ['targetType', 'targetId', 'reason', 'note'], ['targetType', 'targetId', 'reason']);
    if (b.targetType !== 'clip' && b.targetType !== 'account' && b.targetType !== 'comment') throw new ApiError(400, 'bad_target', 'targetType must be clip, comment or account.');
    if (!REPORT_REASONS.includes(b.reason)) throw new ApiError(400, 'bad_reason', 'Unknown report reason.');
    const targetId = str(b.targetId, 'targetId', 100, 1);
    const note = b.note === undefined ? '' : str(b.note, 'note', 500);
    let owner: string;
    if (b.targetType === 'clip') {
      const clip = viewable(q.get('SELECT * FROM clips WHERE id=?', targetId), c.account!.id);
      if (!clip) throw new ApiError(404, 'not_found', 'Clip not found.');
      owner = clip.owner_id;
    } else if (b.targetType === 'comment') {
      const cm = q.get('SELECT * FROM comments WHERE id=?', targetId);
      if (!cm || !viewable(q.get('SELECT * FROM clips WHERE id=?', cm.clip_id), c.account!.id)) throw new ApiError(404, 'not_found', 'Comment not found.');
      owner = cm.account_id;
    } else {
      if (!q.get(`SELECT 1 x FROM accounts WHERE id=? AND status='active'`, targetId)) throw new ApiError(404, 'not_found', 'Account not found.');
      owner = targetId;
    }
    if (owner === c.account!.id) throw new ApiError(400, 'bad_target', 'You cannot report yourself.');
    q.run('INSERT OR IGNORE INTO reports (id, reporter_id, target_type, target_id, reason, note, created_at) VALUES (?,?,?,?,?,?,?)', newId(), c.account!.id, b.targetType, targetId, b.reason, note, now());
    if (b.targetType === 'clip') {
      const n = (q.get(`SELECT COUNT(DISTINCT reporter_id) n FROM reports WHERE target_type='clip' AND target_id=? AND state='open'`, targetId) as Row).n;
      if (n >= config.autoLimitReports) {
        const r = q.run(`UPDATE clips SET moderation='limited', moderation_reason='Limited pending review after reports' WHERE id=? AND moderation='approved'`, targetId);
        if (r.changes) audit(null, 'clip', targetId, 'auto-limit', `${n} reports`);
      }
    }
    c.res.statusCode = 201;
    return { ok: true };
  });

  const social = registerSocial(ctx);
  registerAdmin(ctx, { providers: providers.map((p) => p.id), social });
  registerPages(ctx, social);
  registerBetaUpdates(ctx);
  add('GET', '/terms', 'none', (c) => htmlOut(c.res, 200, renderPolicyPage('terms', config)));
  add('GET', '/privacy', 'none', (c) => htmlOut(c.res, 200, renderPolicyPage('privacy', config)));

  // ---------- housekeeping ----------
  /** Hourly: drop expired sessions/tickets, abandon stale uploads, finish account deletions, freeze yesterday's Clip of the Day. */
  function sweep() {
    const t = now();
    q.run('DELETE FROM sessions WHERE expires_at <= ?', t);
    q.run('DELETE FROM oauth_states WHERE expires_at <= ?', t);
    q.run('DELETE FROM login_tickets WHERE expires_at <= ?', t);
    for (const [k, b] of buckets) if (b.reset <= t) buckets.delete(k);
    let purged = 0;
    for (const c of q.all(`SELECT id FROM clips WHERE upload_state='pending' AND created_at < ?`, t - DAY)) { purgeClip(c.id); purged++; }
    storage.sweepPartials(t, DAY);
    const deleted = finalizeDeletions();
    q.run('DELETE FROM views WHERE at < ?', t - 400 * DAY);
    social.freezeThrough(dayKey(t - DAY));
    return { purged, deleted };
  }

  /** Make thumbnails for ready clips that have none (e.g. ffmpeg was missing at upload time). A few per call. */
  async function backfillThumbs(max = 5) {
    for (const r of q.all(`SELECT id FROM clips WHERE upload_state='ready' AND thumb_key IS NULL AND storage_key IS NOT NULL ORDER BY created_at DESC LIMIT ?`, max)) await makeThumb(r.id);
  }

  const handler: http.RequestListener = async (req, res) => {
    res.setHeader('x-robots-tag', 'noindex, nofollow, noarchive, nosnippet');
    res.setHeader('referrer-policy', 'no-referrer');
    const send = (status: number, body: unknown) => {
      if (res.headersSent) return;
      res.writeHead(status, { 'content-type': 'application/json', ...SECURITY_HEADERS }).end(JSON.stringify(body));
    };
    try {
      let url: URL;
      try { url = new URL(req.url ?? '/', 'http://x'); }
      catch { throw new ApiError(400, 'bad_url', 'Invalid request URL.'); }
      for (const r of routes) {
        const m = r.method === req.method ? r.re.exec(url.pathname) : null;
        if (!m) continue;
        limit(`ip:${clientIp(req)}`, 600, 60_000);
        const header = req.headers.authorization;
        let token = typeof header === 'string' && header.startsWith('Bearer ') ? header.slice(7) : undefined;
        // The staff console uses an HttpOnly cookie; it must also send a custom header so cross-site forms cannot ride it.
        if (!token && url.pathname.startsWith('/v1/admin') && req.headers['x-sixstack-admin'] === '1') {
          token = /(?:^|;\s*)sixstack_admin=([\w-]+)/.exec(String(req.headers.cookie ?? ''))?.[1];
        }
        const account = sessionAccount(token);
        if (account) limit(`acct:${account.id}`, 120, 60_000);
        if (r.auth === 'user' || r.auth === 'admin' || (r.auth === 'optional' && !config.publicDiscovery)) {
          if (!account) throw new ApiError(401, 'unauthorized', 'Sign in required.');
          if (r.auth === 'admin' && account.role !== 'staff') throw new ApiError(403, 'forbidden', 'Staff only.');
          if (!account.setup_done && r.auth !== 'admin' && !(SETUP_OK.test(url.pathname) && req.method !== 'PATCH')) throw new ApiError(403, 'setup_required', 'Finish creating your account first.');
        }
        const ctx2: Ctx = { req, res, url, params: m.slice(1).map(decodeURIComponent), account, token };
        const out = await r.handler(ctx2);
        if (!res.headersSent && !res.writableEnded) send(res.statusCode === 204 ? 204 : res.statusCode === 201 ? 201 : 200, out);
        return;
      }
      throw new ApiError(404, 'not_found', 'No such endpoint.');
    } catch (e) {
      if (e instanceof ApiError) {
        if (!req.url?.startsWith('/v1') && !res.headersSent && req.method === 'GET' && !req.url?.startsWith('/media') && !req.url?.startsWith('/thumb')) return htmlOut(res, e.status, renderMessagePage(e.status === 429 ? 'Slow down' : 'Not found', e.message));
        return send(e.status, { code: e.code, message: e.message });
      }
      console.error('community server error', e);
      send(500, { code: 'internal', message: 'Something went wrong.' });
    }
  };

  return { handler, sweep, now, backfillThumbs, finalizeDeletions };
}
