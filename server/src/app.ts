/** SixStack community API (Phase A: accounts, publish/unpublish/delete own clip, report/block/takedown). */
import crypto from 'node:crypto';
import http from 'node:http';
import { CONSENT_TEXT_VERSION, MAX_TITLE_LENGTH, canChangeVisibility, validatePublishRequest, type ClipVisibility, type PublishClipRequest, type ReportReason } from '../../src/shared/community';
import type { ServerConfig } from './config';
import type { Db } from './db';
import { probeMp4 } from './mp4';
import type { OAuthProvider } from './oauth';
import { renderClipPage, renderMessagePage } from './page';
import { Storage, TooLarge } from './storage';

export interface Deps {
  config: ServerConfig;
  db: Db;
  storage: Storage;
  providers: OAuthProvider[];
  now?: () => number;
}

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); }
}

type Row = Record<string, any>;
interface Ctx {
  req: http.IncomingMessage; res: http.ServerResponse; url: URL; params: string[];
  account?: Row; token?: string;
}
type Handler = (c: Ctx) => Promise<unknown> | unknown;
interface Route { method: string; re: RegExp; auth: 'none' | 'optional' | 'user' | 'admin'; handler: Handler }

const REPORT_REASONS: ReportReason[] = ['spam', 'harassment', 'cheating', 'copyright', 'nsfw', 'doxxing', 'other'];
const BAD_WORDS = ['fuck', 'shit', 'cunt', 'nigger', 'nigga', 'faggot', 'rape', 'nazi', 'hitler'];
const sha = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
const newId = (n = 12) => crypto.randomBytes(n).toString('base64url');
const LOOPBACK = /^http:\/\/(127\.0\.0\.1|localhost|\[::1\]):\d{2,5}(\/[\w\-./]*)?$/;

export function createApp(deps: Deps) {
  const { config, db, storage, providers } = deps;
  const now = deps.now ?? Date.now;
  const routes: Route[] = [];
  const buckets = new Map<string, { n: number; reset: number }>();

  const q = {
    get: (sql: string, ...a: any[]) => db.prepare(sql).get(...a) as Row | undefined,
    all: (sql: string, ...a: any[]) => db.prepare(sql).all(...a) as Row[],
    run: (sql: string, ...a: any[]) => db.prepare(sql).run(...a),
  };
  const audit = (actor: string | null, type: string, target: string, action: string, reason?: string) =>
    q.run('INSERT INTO mod_actions (id, actor_id, target_type, target_id, action, reason, at) VALUES (?,?,?,?,?,?,?)', newId(), actor, type, target, action, reason ?? null, now());

  const add = (method: string, path: string, auth: Route['auth'], handler: Handler) =>
    routes.push({ method, re: new RegExp('^' + path.replace(/:\w+/g, '([^/]+)') + '$'), auth, handler });

  // ---------- helpers ----------
  const limit = (key: string, max: number, windowMs: number) => {
    const t = now();
    const b = buckets.get(key);
    if (!b || b.reset <= t) { buckets.set(key, { n: 1, reset: t + windowMs }); return; }
    if (++b.n > max) throw new ApiError(429, 'rate_limited', 'Too many requests. Try again shortly.');
  };

  async function readJson(req: http.IncomingMessage, max = 64 * 1024): Promise<Row> {
    const chunks: Buffer[] = []; let size = 0;
    for await (const c of req) { size += (c as Buffer).length; if (size > max) throw new ApiError(413, 'too_large', 'Request body too large.'); chunks.push(c as Buffer); }
    if (!size) return {};
    try {
      const v = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (!v || typeof v !== 'object' || Array.isArray(v)) throw 0;
      return v;
    } catch { throw new ApiError(400, 'bad_json', 'Body must be a JSON object.'); }
  }

  /** Reject unknown fields: the upload API has no field for roster uids, other players' names or match ids. */
  function exact(body: Row, allowed: string[], required: string[] = []) {
    const extra = Object.keys(body).filter((k) => !allowed.includes(k));
    if (extra.length) throw new ApiError(400, 'unknown_field', `Unknown field: ${extra[0]}`);
    for (const k of required) if (body[k] === undefined) throw new ApiError(400, 'missing_field', `Missing field: ${k}`);
  }

  const str = (v: unknown, name: string, max: number, min = 0): string => {
    if (typeof v !== 'string' || v.length > max || v.trim().length < min) throw new ApiError(400, 'bad_field', `${name} is invalid.`);
    return v;
  };

  function sessionAccount(token: string | undefined): Row | undefined {
    if (!token) return undefined;
    const s = q.get('SELECT * FROM sessions WHERE token_hash = ?', sha(token));
    if (!s) return undefined;
    if (s.expires_at <= now()) { q.run('DELETE FROM sessions WHERE token_hash = ?', s.token_hash); return undefined; }
    const a = q.get('SELECT * FROM accounts WHERE id = ?', s.account_id);
    return a && a.status === 'active' ? a : undefined;
  }

  const blockedEitherWay = (viewerId: string | undefined, ownerId: string) =>
    !!viewerId && !!q.get('SELECT 1 x FROM blocks WHERE (blocker_id=? AND blocked_id=?) OR (blocker_id=? AND blocked_id=?)', viewerId, ownerId, ownerId, viewerId);

  /** The single visibility rule: private, pending, limited, removed, deleted, suspended-owner and blocked clips are 404 to everyone else. */
  function viewable(clip: Row | undefined, viewerId?: string): Row | undefined {
    if (!clip) return undefined;
    if (viewerId && clip.owner_id === viewerId) return clip.upload_state === 'deleted' && clip.moderation !== 'removed' ? undefined : clip;
    if (clip.upload_state !== 'ready' || clip.moderation !== 'approved' || clip.visibility === 'private') return undefined;
    const owner = q.get('SELECT status FROM accounts WHERE id = ?', clip.owner_id);
    if (!owner || owner.status !== 'active') return undefined;
    if (blockedEitherWay(viewerId, clip.owner_id)) return undefined;
    return clip;
  }

  const ownerName = (id: string) => (q.get('SELECT display_name FROM accounts WHERE id = ?', id)?.display_name as string | undefined) ?? 'deleted account';

  function mediaUrl(clip: Row, scope: 'pub' | 'own'): string {
    const exp = now() + config.signedUrlTtlMs;
    return `${config.publicBaseUrl}/media/${clip.id}?scope=${scope}&exp=${exp}&sig=${storage.sign('GET', scope, clip.id, exp)}`;
  }

  function clipView(clip: Row, viewerId?: string) {
    const mine = viewerId === clip.owner_id;
    const live = clip.upload_state === 'ready' && clip.moderation !== 'removed';
    return {
      id: clip.id, title: clip.title, hero: clip.hero ?? undefined, visibility: clip.visibility, durationMs: clip.duration_ms ?? undefined,
      owner: { id: clip.owner_id, displayName: ownerName(clip.owner_id) },
      createdAt: clip.created_at, publishedAt: clip.published_at ?? undefined,
      pageUrl: `${config.publicBaseUrl}/c/${clip.id}`,
      ...(live ? { mediaUrl: mediaUrl(clip, mine ? 'own' : 'pub') } : {}),
      ...(mine ? { moderation: clip.moderation, moderationReason: clip.moderation_reason ?? undefined, uploadState: clip.upload_state, sizeBytes: clip.size_bytes, localClipId: clip.local_clip_id } : {}),
    };
  }

  function accountView(a: Row) {
    return { id: a.id, displayName: a.display_name, bio: a.bio, role: a.role, provider: a.provider, email: a.email ?? undefined, createdAt: a.created_at };
  }

  function validName(name: unknown): string {
    if (typeof name !== 'string') throw new ApiError(400, 'bad_name', 'Display name is required.');
    const n = name.trim();
    if (!/^[A-Za-z0-9_.-]{3,24}$/.test(n)) throw new ApiError(400, 'bad_name', 'Use 3-24 letters, numbers, dot, dash or underscore.');
    const flat = n.toLowerCase().replace(/[0@]/g, 'o').replace(/[1!]/g, 'i').replace(/3/g, 'e').replace(/[$5]/g, 's').replace(/[^a-z]/g, '');
    if (BAD_WORDS.some((w) => flat.includes(w))) throw new ApiError(400, 'bad_name', 'Please choose a different display name.');
    return n;
  }

  function uniqueDefaultName(seed: string | undefined): string {
    const base = (seed ?? 'player').replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 18) || 'player';
    for (let i = 0; i < 20; i++) {
      const candidate = (base.length >= 3 ? base : base + 'user') + (i === 0 && !q.get('SELECT 1 x FROM accounts WHERE display_name_ci = ?', base.toLowerCase()) ? '' : Math.floor(1000 + Math.random() * 9000));
      try { validName(candidate); } catch { continue; }
      if (!q.get('SELECT 1 x FROM accounts WHERE display_name_ci = ?', candidate.toLowerCase())) return candidate;
    }
    return 'player' + newId(4).replace(/[^A-Za-z0-9]/g, 'x');
  }

  const matches = (list: string[], provider: string, subject: string, email?: string) =>
    list.includes(`${provider}:${subject}`.toLowerCase()) || (!!email && list.includes(email.toLowerCase()));

  /** Hard-purge a clip's stored copy and metadata (keeps a blank tombstone row for reports and idempotency). */
  function purgeClip(id: string, how: { removed?: string } = {}) {
    const c = q.get('SELECT * FROM clips WHERE id = ?', id);
    if (!c) return;
    if (c.storage_key) storage.delete(c.storage_key);
    q.run(`UPDATE clips SET upload_state='deleted', storage_key=NULL, deleted_at=?, visibility='private', ${how.removed ? 'moderation=\'removed\', moderation_reason=?' : 'title=\'\', hero=NULL, local_clip_id=\'\''} WHERE id=?`,
      ...[now(), ...(how.removed ? [how.removed] : []), id]);
  }

  const usage = (ownerId: string) => q.get(`SELECT COALESCE(SUM(size_bytes),0) bytes, COUNT(*) n FROM clips WHERE owner_id=? AND upload_state IN ('pending','ready')`, ownerId)!;

  // ---------- health ----------
  add('GET', '/health', 'none', () => ({ ok: true, schema: (q.get('PRAGMA user_version') as Row).user_version }));
  add('GET', '/v1/providers', 'none', () => ({ providers: providers.map((p) => p.id) }));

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

  add('GET', '/v1/auth/callback', 'none', async (c) => {
    const state = c.url.searchParams.get('state') ?? '';
    const code = c.url.searchParams.get('code') ?? '';
    const st = q.get('SELECT * FROM oauth_states WHERE state = ?', state);
    if (st) q.run('DELETE FROM oauth_states WHERE state = ?', state); // single use
    const fail = (msg: string) => htmlOut(c.res, 400, renderMessagePage('Sign-in failed', msg));
    if (!st || st.expires_at <= now()) return fail('This sign-in link expired. Go back to SixStack and try again.');
    const provider = providers.find((p) => p.id === st.provider)!;
    if (!code || c.url.searchParams.get('error')) return fail('Sign-in was cancelled.');
    let ident;
    try { ident = await provider.exchange({ code, redirectUri: `${config.publicBaseUrl}/v1/auth/callback` }); }
    catch { return fail('The sign-in provider rejected the request.'); }
    if (config.allowList.length && !matches(config.allowList, provider.id, ident.subject, ident.email)) return fail('This account is not on the beta list.');
    let acct = q.get('SELECT * FROM accounts WHERE provider=? AND subject=?', provider.id, ident.subject);
    const role = matches(config.admins, provider.id, ident.subject, ident.email) ? 'staff' : 'user';
    if (!acct) {
      const id = newId();
      const name = uniqueDefaultName(ident.name);
      q.run('INSERT INTO accounts (id, provider, subject, email, display_name, display_name_ci, created_at, role) VALUES (?,?,?,?,?,?,?,?)', id, provider.id, ident.subject, ident.email ?? null, name, name.toLowerCase(), now(), role);
      acct = q.get('SELECT * FROM accounts WHERE id=?', id)!;
    } else q.run('UPDATE accounts SET role=?, email=COALESCE(?, email) WHERE id=?', role, ident.email ?? null, acct.id);
    if (acct.status !== 'active') return fail('This account is suspended.');
    const ticket = newId(24);
    q.run('INSERT INTO login_tickets (ticket_hash, account_id, challenge, expires_at) VALUES (?,?,?,?)', sha(ticket), acct.id, st.challenge, now() + 2 * 60_000);
    const dest = new URL(st.client_redirect);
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
    const token = newId(32);
    const expiresAt = now() + config.sessionTtlMs;
    q.run('INSERT INTO sessions (token_hash, account_id, created_at, expires_at) VALUES (?,?,?,?)', sha(token), t.account_id, now(), expiresAt);
    return { token, expiresAt, account: accountView(q.get('SELECT * FROM accounts WHERE id=?', t.account_id)!) };
  });

  add('DELETE', '/v1/auth/session', 'user', (c) => { q.run('DELETE FROM sessions WHERE token_hash=?', sha(c.token!)); return { ok: true }; });

  // ---------- me ----------
  add('GET', '/v1/me', 'user', (c) => accountView(c.account!));
  add('PATCH', '/v1/me', 'user', async (c) => {
    const b = await readJson(c.req);
    exact(b, ['displayName', 'bio']);
    if (b.displayName !== undefined) {
      const name = validName(b.displayName);
      const taken = q.get('SELECT id FROM accounts WHERE display_name_ci = ? AND id != ?', name.toLowerCase(), c.account!.id);
      if (taken) throw new ApiError(409, 'name_taken', 'That display name is taken.');
      q.run('UPDATE accounts SET display_name=?, display_name_ci=? WHERE id=?', name, name.toLowerCase(), c.account!.id);
    }
    if (b.bio !== undefined) q.run('UPDATE accounts SET bio=? WHERE id=?', str(b.bio, 'bio', 200).replace(/[\u0000-\u001f\u007f]/g, ' '), c.account!.id);
    return accountView(q.get('SELECT * FROM accounts WHERE id=?', c.account!.id)!);
  });
  add('DELETE', '/v1/me', 'user', (c) => {
    const id = c.account!.id;
    for (const clip of q.all('SELECT id FROM clips WHERE owner_id=?', id)) purgeClip(clip.id);
    q.run('DELETE FROM sessions WHERE account_id=?', id);
    q.run('DELETE FROM login_tickets WHERE account_id=?', id);
    q.run('DELETE FROM blocks WHERE blocker_id=? OR blocked_id=?', id, id);
    q.run('DELETE FROM reports WHERE reporter_id=?', id);
    q.run('DELETE FROM consents WHERE account_id=?', id);
    q.run('DELETE FROM idempotency WHERE account_id=?', id);
    q.run(`UPDATE accounts SET status='deleted', deleted_at=?, provider=NULL, subject=NULL, email=NULL, display_name=NULL, display_name_ci=NULL, bio='', role='user' WHERE id=?`, now(), id);
    audit(null, 'account', id, 'self-delete');
    return { ok: true };
  });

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
    exact(b, ['clipId', 'title', 'hero', 'visibility', 'consent', 'sizeBytes'], ['clipId', 'title', 'visibility', 'consent', 'sizeBytes']);
    const consent = b.consent;
    if (!consent || typeof consent !== 'object' || Array.isArray(consent)) throw new ApiError(400, 'consent_required', 'Consent is required.');
    exact(consent, ['textVersion', 'acceptedAt', 'ownsContent', 'understandsNamesVisible']);
    if (b.visibility !== 'public' && b.visibility !== 'unlisted') throw new ApiError(400, 'bad_visibility', 'Visibility must be public or unlisted.');
    if (typeof b.clipId !== 'string' || b.clipId.length > 100 || typeof b.title !== 'string') throw new ApiError(400, 'bad_field', 'Invalid clip fields.');
    if (b.hero !== undefined && (typeof b.hero !== 'string' || !/^[A-Za-z0-9 .'&-]{1,40}$/.test(b.hero))) throw new ApiError(400, 'bad_hero', 'Invalid hero.');
    const req: PublishClipRequest = { clipId: b.clipId, title: b.title, hero: b.hero, visibility: b.visibility, consent: consent as PublishClipRequest['consent'] };
    const problem = validatePublishRequest(req);
    if (problem) throw new ApiError(400, 'consent_required', problem);
    const size = b.sizeBytes;
    if (!Number.isInteger(size) || size <= 0) throw new ApiError(400, 'bad_size', 'sizeBytes must be a positive integer.');
    if (size > config.maxClipBytes) throw new ApiError(413, 'clip_too_large', `Clips are limited to ${Math.round(config.maxClipBytes / 1048576)} MB.`);
    const u = usage(acct.id);
    if (u.n + 1 > config.quotaClips || u.bytes + size > config.quotaBytes) throw new ApiError(403, 'quota_exceeded', 'You have reached your hosting quota. Delete a shared clip to make room.');
    if ((q.get(`SELECT COUNT(*) n FROM clips WHERE owner_id=? AND created_at > ?`, acct.id, now() - 86_400_000) as Row).n >= 20) throw new ApiError(429, 'upload_limit', 'Daily upload limit reached.');
    const id = newId(10);
    const storageKey = newId(16);
    q.run(`INSERT INTO clips (id, owner_id, local_clip_id, title, hero, size_bytes, visibility, moderation, upload_state, storage_key, created_at) VALUES (?,?,?,?,?,?,?, 'pending','pending',?,?)`,
      id, acct.id, b.clipId, b.title.trim(), b.hero ?? null, size, b.visibility, storageKey, now());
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

  add('POST', '/v1/clips/:id/complete', 'user', (c) => {
    const clip = q.get('SELECT * FROM clips WHERE id=? AND owner_id=?', c.params[0], c.account!.id);
    if (!clip || clip.upload_state !== 'pending') throw new ApiError(404, 'not_found', 'No pending upload with that id.');
    const reject = (code: string, msg: string, status = 422): never => { purgeClip(clip.id); throw new ApiError(status, code, msg); };
    const size = storage.size(clip.storage_key);
    if (size === undefined) throw new ApiError(409, 'no_upload', 'Nothing was uploaded for this clip yet.');
    if (size > config.maxClipBytes) reject('clip_too_large', 'File is too large.', 413);
    const info = probeMp4(storage.path(clip.storage_key));
    if ('error' in info) return reject('bad_media', info.error);
    if (info.durationMs > config.maxClipSeconds * 1000 + 500) return reject('clip_too_long', `Clips are limited to ${config.maxClipSeconds} seconds.`);
    // The uploading user approves their own post: no staff pre-approval. Takedown/removal remain staff powers.
    q.run(`UPDATE clips SET upload_state='ready', moderation='approved', duration_ms=?, size_bytes=?, published_at=? WHERE id=?`, info.durationMs, size, now(), clip.id);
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
    exact(b, ['title', 'visibility']);
    if (b.title !== undefined) {
      const t = str(b.title, 'title', MAX_TITLE_LENGTH, 1).trim();
      if (/[\u0000-\u001f\u007f]/.test(t)) throw new ApiError(400, 'bad_field', 'title is invalid.');
      q.run('UPDATE clips SET title=? WHERE id=?', t, clip.id);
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

  add('GET', '/v1/feed', 'optional', (c) => {
    const cursor = c.url.searchParams.get('cursor');
    const [cAt, cId] = cursor ? cursor.split('.') : ['', ''];
    const rows = q.all(`SELECT c.* FROM clips c JOIN accounts a ON a.id=c.owner_id
      WHERE c.visibility='public' AND c.moderation='approved' AND c.upload_state='ready' AND a.status='active'
      ${cursor ? 'AND (c.published_at < ? OR (c.published_at = ? AND c.id < ?))' : ''}
      ORDER BY c.published_at DESC, c.id DESC LIMIT 100`, ...(cursor ? [Number(cAt), Number(cAt), cId] : []))
      .filter((r) => !blockedEitherWay(c.account?.id, r.owner_id)).slice(0, 20);
    const last = rows[rows.length - 1];
    return { clips: rows.map((r) => clipView(r, c.account?.id)), nextCursor: rows.length === 20 ? `${last.published_at}.${last.id}` : undefined };
  });

  // ---------- media + public page ----------
  add('GET', '/media/:id', 'none', (c) => {
    const scope = c.url.searchParams.get('scope') ?? '';
    const exp = Number(c.url.searchParams.get('exp'));
    const clip = q.get('SELECT * FROM clips WHERE id=?', c.params[0]);
    if (!clip || (scope !== 'pub' && scope !== 'own') || !storage.verify('GET', scope, clip.id, exp, c.url.searchParams.get('sig') ?? '', now())) throw new ApiError(404, 'not_found', 'Not found.');
    const live = clip.upload_state === 'ready' && clip.moderation !== 'removed' && clip.storage_key;
    const publicOk = clip.moderation === 'approved' && clip.visibility !== 'private' && q.get('SELECT status FROM accounts WHERE id=?', clip.owner_id)?.status === 'active';
    if (!live || (scope === 'pub' && !publicOk)) throw new ApiError(404, 'not_found', 'Not found.'); // unpublish revokes live links at once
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
    storage.open(clip.storage_key, { start, end }).pipe(c.res);
    return undefined;
  });

  add('GET', '/c/:id', 'none', (c) => {
    const clip = viewable(q.get('SELECT * FROM clips WHERE id=?', c.params[0]));
    if (!clip) return htmlOut(c.res, 404, renderMessagePage('Clip not found', 'This clip does not exist or is no longer shared.'));
    htmlOut(c.res, 200, renderClipPage({ title: clip.title, hero: clip.hero ?? undefined, owner: ownerName(clip.owner_id), mediaUrl: mediaUrl(clip, 'pub'), baseUrl: config.publicBaseUrl }));
  });

  // ---------- blocks and reports ----------
  add('PUT', '/v1/blocks/:accountId', 'user', (c) => {
    const target = q.get(`SELECT id FROM accounts WHERE id=? AND status!='deleted'`, c.params[0]);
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
    if (b.targetType !== 'clip' && b.targetType !== 'account') throw new ApiError(400, 'bad_target', 'targetType must be clip or account.');
    if (!REPORT_REASONS.includes(b.reason)) throw new ApiError(400, 'bad_reason', 'Unknown report reason.');
    const targetId = str(b.targetId, 'targetId', 100, 1);
    const note = b.note === undefined ? '' : str(b.note, 'note', 500);
    let owner: string;
    if (b.targetType === 'clip') {
      const clip = viewable(q.get('SELECT * FROM clips WHERE id=?', targetId), c.account!.id);
      if (!clip) throw new ApiError(404, 'not_found', 'Clip not found.');
      owner = clip.owner_id;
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

  // ---------- staff / owner admin ----------
  add('GET', '/v1/admin/reports', 'admin', (c) => ({ reports: q.all(`SELECT * FROM reports WHERE state=? ORDER BY created_at LIMIT 200`, c.url.searchParams.get('state') ?? 'open') }));
  add('POST', '/v1/admin/reports/:id/resolve', 'admin', async (c) => {
    const b = await readJson(c.req); exact(b, ['state'], ['state']);
    if (b.state !== 'actioned' && b.state !== 'dismissed') throw new ApiError(400, 'bad_state', 'state must be actioned or dismissed.');
    const r = q.run('UPDATE reports SET state=?, handled_by=?, handled_at=? WHERE id=?', b.state, c.account!.id, now(), c.params[0]);
    if (!r.changes) throw new ApiError(404, 'not_found', 'Report not found.');
    audit(c.account!.id, 'report', c.params[0], b.state);
    return { ok: true };
  });
  add('POST', '/v1/admin/clips/:id/remove', 'admin', async (c) => {
    const b = await readJson(c.req); exact(b, ['reason'], ['reason']);
    const reason = str(b.reason, 'reason', 300, 1);
    if (!q.get('SELECT 1 x FROM clips WHERE id=?', c.params[0])) throw new ApiError(404, 'not_found', 'Clip not found.');
    purgeClip(c.params[0], { removed: reason }); // takedown purges the stored copy too
    audit(c.account!.id, 'clip', c.params[0], 'remove', reason);
    return { ok: true };
  });
  add('POST', '/v1/admin/clips/:id/approve', 'admin', (c) => {
    const r = q.run(`UPDATE clips SET moderation='approved', moderation_reason=NULL WHERE id=? AND moderation='limited'`, c.params[0]);
    if (!r.changes) throw new ApiError(404, 'not_found', 'No limited clip with that id.');
    audit(c.account!.id, 'clip', c.params[0], 'approve');
    return { ok: true };
  });
  add('POST', '/v1/admin/accounts/:id/suspend', 'admin', async (c) => {
    const b = await readJson(c.req); exact(b, ['reason'], ['reason']);
    const r = q.run(`UPDATE accounts SET status='suspended' WHERE id=? AND status='active' AND role!='staff'`, c.params[0]);
    if (!r.changes) throw new ApiError(404, 'not_found', 'No active account with that id.');
    q.run('DELETE FROM sessions WHERE account_id=?', c.params[0]);
    audit(c.account!.id, 'account', c.params[0], 'suspend', str(b.reason, 'reason', 300, 1));
    return { ok: true };
  });
  add('POST', '/v1/admin/accounts/:id/restore', 'admin', (c) => {
    const r = q.run(`UPDATE accounts SET status='active' WHERE id=? AND status='suspended'`, c.params[0]);
    if (!r.changes) throw new ApiError(404, 'not_found', 'No suspended account with that id.');
    audit(c.account!.id, 'account', c.params[0], 'restore');
    return { ok: true };
  });

  // ---------- housekeeping ----------
  /** Hourly: drop expired sessions/tickets, abandon uploads never completed within 24 h (purging their bytes). */
  function sweep() {
    const t = now();
    q.run('DELETE FROM sessions WHERE expires_at <= ?', t);
    q.run('DELETE FROM oauth_states WHERE expires_at <= ?', t);
    q.run('DELETE FROM login_tickets WHERE expires_at <= ?', t);
    for (const [k, b] of buckets) if (b.reset <= t) buckets.delete(k);
    let purged = 0;
    for (const c of q.all(`SELECT id FROM clips WHERE upload_state='pending' AND created_at < ?`, t - 86_400_000)) { purgeClip(c.id); purged++; }
    storage.sweepPartials(t, 86_400_000);
    return { purged };
  }

  function htmlOut(res: http.ServerResponse, status: number, body: string) {
    res.writeHead(status, {
      'content-type': 'text/html; charset=utf-8', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'cache-control': 'no-store',
      'content-security-policy': "default-src 'none'; media-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    }).end(body);
  }

  const handler: http.RequestListener = async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    const send = (status: number, body: unknown) => {
      if (res.headersSent) return;
      res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }).end(JSON.stringify(body));
    };
    try {
      for (const r of routes) {
        const m = r.method === req.method ? r.re.exec(url.pathname) : null;
        if (!m) continue;
        limit(`ip:${req.socket.remoteAddress}`, 600, 60_000);
        const header = req.headers.authorization;
        const token = typeof header === 'string' && header.startsWith('Bearer ') ? header.slice(7) : undefined;
        const account = sessionAccount(token);
        if (r.auth === 'user' || r.auth === 'admin') {
          if (!account) throw new ApiError(401, 'unauthorized', 'Sign in required.');
          if (r.auth === 'admin' && account.role !== 'staff') throw new ApiError(403, 'forbidden', 'Staff only.');
          limit(`acct:${account.id}`, 60, 60_000);
        }
        const ctx: Ctx = { req, res, url, params: m.slice(1).map(decodeURIComponent), account, token };
        const out = await r.handler(ctx);
        if (!res.headersSent && !res.writableEnded) send(res.statusCode === 204 ? 204 : res.statusCode === 201 ? 201 : 200, out);
        return;
      }
      throw new ApiError(404, 'not_found', 'No such endpoint.');
    } catch (e) {
      if (e instanceof ApiError) return send(e.status, { code: e.code, message: e.message });
      console.error('community server error', e);
      send(500, { code: 'internal', message: 'Something went wrong.' });
    }
  };

  return { handler, sweep, now };
}
