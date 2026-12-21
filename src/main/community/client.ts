/** Desktop client for the SixStack community server. Upload of a rendered/shared copy only; see publish.ts. */
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { CONSENT_TEXT_VERSION, OWNER_LIMITS, SIGN_IN_ERRORS, TERMS_VERSION, clipCounts, validatePublishRequest, type ClipVisibility, type PublishConsent, type ReportReason } from '../../shared/community';
import type { ClipSidecar } from '../../shared/types';
import { CommunityStore, resolveServerUrl } from './settings';
import type { TokenStore } from './token-store';

export class CommunityError extends Error {
  constructor(message: string, public code = 'error', public status = 0) { super(message); }
}

export interface Loopback { redirectUri: string; ticket: Promise<string>; close(): void }

export interface ClientDeps {
  store: CommunityStore;
  beta?: boolean;
  packaged?: boolean;
  tokens: Pick<TokenStore, 'get' | 'set' | 'clear'>;
  openExternal(url: string): void | Promise<void>;
  /** Directory for temporary share copies (never the library). */
  stagingDir: string;
  /** Make a rendered/shared copy of a library clip inside stagingDir and return its path. */
  makeShareCopy(videoFile: string, stagingDir: string): Promise<string>;
  /** Library-clip resolver: throws unless the file is a clip in the library, returns its sidecar. */
  readClip(videoFile: string): { videoFile: string; sidecar: ClipSidecar };
  /** Library video file for a local clip id (to re-send a missing cover for clips shared earlier). */
  findClipFile?(localClipId: string): string | undefined;
  /** Optional fallback cover generator (writes a JPEG to `outFile`) when `<clip>.cover.jpg` is missing. */
  makeCover?(videoFile: string, outFile: string): Promise<boolean>;
  fetch?: typeof fetch;
  env?: Record<string, string | undefined>;
  startLoopback?: () => Promise<Loopback>;
  now?: () => number;
}

export interface PublishInput { videoFile: string; title: string; hero?: string; visibility: 'public' | 'unlisted'; consent: PublishConsent }
export interface SharedClip { id: string; hasThumb?: boolean; pageUrl: string; title: string; visibility: ClipVisibility; moderation?: string; moderationReason?: string; mediaUrl?: string }

const PAGE_STYLE = 'body{margin:0;background:#0e0f1a;color:#eceef2;font:16px/1.5 system-ui,sans-serif;display:grid;place-items:center;min-height:100vh}main{max-width:460px;margin:16px;background:#171a2b;border:1px solid #2a2d3d;border-radius:14px;padding:28px}h1{margin:0 0 8px;font-size:1.4rem}p{color:#aab0bd}';
const loopbackPage = (title: string, body: string, ok: boolean) =>
  `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>SixStack</title><style>${PAGE_STYLE}h1{color:${ok ? '#4ade80' : '#f87171'}}</style><main role="${ok ? 'status' : 'alert'}"><h1>${title}</h1><p>${body}</p></main></html>`;

export function startLoopback(timeoutMs = 5 * 60_000): Promise<Loopback> {
  return new Promise((resolveStart, rejectStart) => {
    let done: (t: string) => void = () => undefined, fail: (e: Error) => void = () => undefined;
    const ticket = new Promise<string>((res, rej) => { done = res; fail = rej; });
    ticket.catch(() => undefined);
    const server = http.createServer((req, res) => {
      const u = new URL(req.url ?? '/', 'http://127.0.0.1');
      const t = u.pathname === '/cb' ? u.searchParams.get('ticket') : null;
      const err = u.pathname === '/cb' ? u.searchParams.get('error') : null;
      const headers = { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'" };
      if (err) {
        const message = SIGN_IN_ERRORS[err] ?? 'Sign-in did not complete.';
        res.writeHead(200, headers).end(loopbackPage('Sign-in did not work', `${message} You can close this tab and go back to SixStack.`, false));
        fail(new CommunityError(message, err));
      } else if (t) {
        res.writeHead(200, headers).end(loopbackPage('You are signed in', 'You can close this tab and return to SixStack.', true));
        done(t);
      } else res.writeHead(404, headers).end('Not found');
    });
    const timer = setTimeout(() => fail(new CommunityError('Sign-in timed out. Try again.', 'timeout')), timeoutMs);
    timer.unref();
    server.on('error', rejectStart);
    server.listen(0, '127.0.0.1', () => {
      const port = (server.address() as { port: number }).port;
      resolveStart({ redirectUri: `http://127.0.0.1:${port}/cb`, ticket, close: () => { clearTimeout(timer); server.close(); server.closeAllConnections?.(); } });
    });
  });
}

export class CommunityClient {
  private f: typeof fetch;
  constructor(private d: ClientDeps) { this.f = d.fetch ?? fetch; }

  serverUrl(): string | undefined { return resolveServerUrl(this.d.store.get(), this.d.env, this.d.beta, this.d.packaged); }
  signedIn(): boolean { return !!this.d.tokens.get(); }
  /** For the private-beta updater (main/beta-updater.ts): this server's origin and the signed-in token, or undefined when signed out. */
  betaUpdateSession(): { origin: string; token: string } | undefined {
    const origin = this.serverUrl(), token = this.d.tokens.get();
    return origin && token ? { origin, token } : undefined;
  }

  private async api<T = any>(method: string, p: string, body?: unknown, extra: { auth?: boolean; headers?: Record<string, string>; signal?: AbortSignal } = {}): Promise<T> {
    const base = this.serverUrl();
    if (!base) throw new CommunityError('No community server is configured.', 'no_server');
    const token = this.d.tokens.get();
    if (extra.auth !== false && !token) throw new CommunityError('Sign in to the community first.', 'signed_out');
    let res: Response;
    try {
      res = await this.f(base + p, {
        method, redirect: 'error', signal: extra.signal ?? AbortSignal.timeout(15000),
        headers: { ...(body !== undefined && !Buffer.isBuffer(body) ? { 'content-type': 'application/json' } : {}), ...(extra.auth !== false && token ? { authorization: `Bearer ${token}` } : {}), ...extra.headers },
        body: body === undefined ? undefined : Buffer.isBuffer(body) ? new Uint8Array(body) : JSON.stringify(body),
      });
    } catch (e) {
      if ((e as Error).name === 'AbortError') throw new CommunityError('Cancelled.', 'cancelled');
      throw new CommunityError('Could not reach the community server. Your clips are unaffected; try again later.', 'offline');
    }
    const text = await res.text();
    let json: any; try { json = text ? JSON.parse(text) : {}; } catch { json = {}; }
    if (!res.ok) {
      if (res.status === 401 && extra.auth !== false && token === this.d.tokens.get()) this.clearSession(); // expired or revoked session
      throw new CommunityError(json.message ?? `Server error (${res.status})`, json.code ?? 'error', res.status);
    }
    return json as T;
  }

  providers(): Promise<{ providers: string[]; info?: any }> { return this.api('GET', '/v1/providers', undefined, { auth: false }); }
  me() { return this.api('GET', '/v1/me'); }

  async signIn(provider: string): Promise<{ account: any; restored: boolean }> {
    const verifier = crypto.randomBytes(32).toString('base64url');
    const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
    const loop = await (this.d.startLoopback ?? startLoopback)();
    try {
      const start = await this.api<{ url: string }>('POST', '/v1/auth/start', { provider, challenge, clientRedirect: loop.redirectUri }, { auth: false });
      if (!/^https:\/\//.test(start.url)) throw new CommunityError('The server returned an invalid sign-in address.', 'bad_url');
      await this.d.openExternal(start.url);
      const ticket = await loop.ticket;
      const out = await this.api<{ token: string; account: any; restored?: boolean }>('POST', '/v1/auth/token', { ticket, verifier }, { auth: false });
      this.clearSession();
      this.d.tokens.set(out.token);
      return { account: out.account, restored: out.restored === true };
    } finally { loop.close(); }
  }

  private clearSession() {
    this.d.tokens.clear();
    // Publishing permission belongs to this sign-in, never the next person using this PC.
    this.d.store.update((s) => { s.shared = {}; s.autoShare = { ...s.autoShare, enabled: false, consent: undefined }; });
  }

  async signOut(): Promise<void> {
    try { if (this.signedIn()) await this.api('DELETE', '/v1/auth/session'); } catch { /* local sign-out always succeeds */ }
    this.clearSession();
  }

  /** Schedules deletion (30-day grace); the account and its clips vanish at once, signing in again within the grace period undoes it. */
  async deleteAccount(): Promise<{ deleteAfter: number; graceDays: number }> {
    const out = await this.api<{ deleteAfter: number; graceDays: number }>('DELETE', '/v1/me');
    this.clearSession();
    return { deleteAfter: out.deleteAfter, graceDays: out.graceDays };
  }

  nameAvailable(name: string): Promise<{ available: boolean; problem?: string }> { return this.api('GET', `/v1/me/name-available?name=${encodeURIComponent(name)}`); }
  setupAccount(input: { displayName: string; gameUsername?: string; ageConfirmed: boolean; acceptTerms: boolean; acceptPrivacy: boolean }) {
    return this.api('POST', '/v1/me/setup', { ...input, gameUsername: input.gameUsername || undefined, termsVersion: TERMS_VERSION });
  }
  updateProfile(patch: { displayName?: string; bio?: string; gameUsername?: string }) { return this.api('PATCH', '/v1/me', patch); }

  // ---------- community browsing and engagement (all server-side rules; the client only forwards) ----------
  feed(o: { sort?: string; hero?: string; cursor?: string }) {
    const p = new URLSearchParams();
    if (o.sort) p.set('sort', o.sort); if (o.hero) p.set('hero', o.hero); if (o.cursor) p.set('cursor', o.cursor);
    return this.api('GET', `/v1/feed?${p}`);
  }
  heroes() { return this.api('GET', '/v1/heroes'); }
  clip(id: string) { return this.api('GET', `/v1/clips/${encodeURIComponent(id)}`); }
  view(id: string, watchedSeconds: number) { return this.api('POST', `/v1/clips/${encodeURIComponent(id)}/view`, { watchedSeconds }); }
  react(id: string, kind: string | null) {
    return kind ? this.api('PUT', `/v1/clips/${encodeURIComponent(id)}/reaction`, { kind }) : this.api('DELETE', `/v1/clips/${encodeURIComponent(id)}/reaction`);
  }
  like(id: string, on: boolean) { return this.api(on ? 'PUT' : 'DELETE', `/v1/clips/${encodeURIComponent(id)}/like`, on ? {} : undefined); }
  renameClip(cloudId: string, title: string) { return this.api('PATCH', `/v1/clips/${encodeURIComponent(cloudId)}`, { title: title.trim() }); }
  vote(id: string) { return this.api('POST', `/v1/clips/${encodeURIComponent(id)}/vote`, {}); }
  comments(id: string, cursor?: string) { return this.api('GET', `/v1/clips/${encodeURIComponent(id)}/comments${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`); }
  postComment(id: string, body: string) { return this.api('POST', `/v1/clips/${encodeURIComponent(id)}/comments`, { body }); }
  editComment(commentId: string, body: string) { return this.api('PATCH', `/v1/comments/${encodeURIComponent(commentId)}`, { body }); }
  deleteComment(commentId: string) { return this.api('DELETE', `/v1/comments/${encodeURIComponent(commentId)}`); }
  setCommentsEnabled(cloudId: string, enabled: boolean) { return this.api('PATCH', `/v1/clips/${encodeURIComponent(cloudId)}`, { commentsEnabled: enabled }); }
  cotd(day?: string) { return this.api('GET', `/v1/cotd${day ? `?day=${encodeURIComponent(day)}` : ''}`); }
  cotdArchive(cursor?: string) { return this.api('GET', `/v1/cotd/archive${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`); }
  leaderboard(o: { scope?: string; by?: string; hero?: string }) {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(o)) if (v) p.set(k, v);
    return this.api('GET', `/v1/leaderboards/clips?${p}`);
  }

  async mine() {
    const session = this.d.tokens.get();
    const out = await this.api<{ clips: (SharedClip & { localClipId?: string; uploadState?: string })[]; usage: { bytes: number; n: number; quotaBytes: number; quotaClips: number } }>('GET', '/v1/me/clips');
    if (session === this.d.tokens.get()) this.d.store.update((s) => {
      s.shared = {};
      for (const c of out.clips) if (c.localClipId && c.uploadState === 'ready' && !s.shared[c.localClipId]) {
        s.shared[c.localClipId] = { cloudId: c.id, pageUrl: c.pageUrl, visibility: c.visibility };
      }
    });
    // Clips shared before covers were uploaded: send the local cover once so the feed shows a real thumbnail.
    const missing = out.clips.filter((c) => c.hasThumb === false && c.localClipId && c.uploadState === 'ready' && (c as { moderation?: string }).moderation !== 'removed');
    for (const c of missing.slice(0, 12)) {
      const file = this.d.findClipFile?.(c.localClipId!);
      if (!file || session !== this.d.tokens.get()) continue;
      if (await this.uploadCover(c.id, file)) c.hasThumb = true;
    }
    return out;
  }

  /** Sends the clip's own cover (.cover.jpg next to the video, or a staging cover generated on demand). Best effort: the server also makes a thumbnail with ffmpeg. */
  async uploadCover(cloudId: string, videoFile: string, signal?: AbortSignal): Promise<boolean> {
    let tmpCover: string | undefined;
    try {
      const cover = videoFile.replace(/\.mp4$/i, '.cover.jpg');
      let fileToSend: string | undefined;
      if (cover !== videoFile && fs.existsSync(cover)) {
        const sz = fs.statSync(cover).size;
        if (sz > 0 && sz <= 900_000) fileToSend = cover;
      }
      if (!fileToSend && this.d.makeCover) {
        fs.mkdirSync(this.d.stagingDir, { recursive: true });
        tmpCover = path.join(this.d.stagingDir, `${crypto.randomUUID()}.cover.jpg`);
        const ok = await this.d.makeCover(videoFile, tmpCover).catch(() => false);
        if (ok && fs.existsSync(tmpCover)) {
          const sz = fs.statSync(tmpCover).size;
          if (sz > 0 && sz <= 900_000) fileToSend = tmpCover;
        }
      }
      if (!fileToSend) return false;
      await this.api('PUT', `/v1/clips/${encodeURIComponent(cloudId)}/thumb`, fs.readFileSync(fileToSend), { headers: { 'content-type': 'image/jpeg' }, signal });
      return true;
    } catch { return false; }
    finally {
      if (tmpCover) fs.rmSync(tmpCover, { force: true });
    }
  }

  /**
   * Publish a rendered/shared COPY of a library clip. Order matters and is tested:
   * 1. validate consent (nothing else happens without both checkboxes at the current text version),
   * 2. make the copy in the staging dir (never the library original),
   * 3. create + upload + complete, deleting the cloud clip again if anything after creation fails.
   */
  async publish(input: PublishInput, opts: { auto?: boolean; signal?: AbortSignal } = {}): Promise<{ cloudId: string; pageUrl: string }> {
    const problem = validatePublishRequest({ clipId: 'x', title: String(input?.title ?? ''), hero: input?.hero, visibility: input?.visibility, consent: input?.consent });
    if (problem) throw new CommunityError(problem, 'consent_required');
    if (input.visibility !== 'public' && input.visibility !== 'unlisted') throw new CommunityError('Choose Public or Unlisted.', 'bad_visibility');
    const session = this.d.tokens.get();
    if (!session) throw new CommunityError('Sign in to the community first.', 'signed_out');
    const { videoFile, sidecar } = this.d.readClip(input.videoFile);
    if (sidecar.durationMs > OWNER_LIMITS.maxSharedClipSeconds * 1000) throw new CommunityError(`Shared clips are limited to ${OWNER_LIMITS.maxSharedClipSeconds} seconds. This clip is ${Math.round(sidecar.durationMs / 1000)} s; trim it in Studio first.`, 'clip_too_long');
    const prior = this.d.store.get().shared[sidecar.id];
    if (prior) throw new CommunityError('This clip is already shared.', 'already_shared');

    fs.mkdirSync(this.d.stagingDir, { recursive: true });
    const copy = await this.d.makeShareCopy(videoFile, this.d.stagingDir);
    // Only ever upload (or delete) a file inside the staging folder: never the library original.
    if (path.resolve(copy) === path.resolve(videoFile) || !path.resolve(copy).startsWith(path.resolve(this.d.stagingDir) + path.sep)) {
      throw new CommunityError('Refusing to upload anything but a share copy.', 'not_a_copy');
    }
    const counts = clipCounts(sidecar);
    let cloudId: string | undefined;
    try {
      if (this.d.tokens.get() !== session || (opts.auto && !this.d.store.get().autoShare.enabled)) throw new CommunityError('Sharing cancelled.', 'cancelled');
      const bytes = fs.readFileSync(copy);
      const created = await this.api<{ clip: SharedClip; upload: { url: string } }>('POST', '/v1/clips',
        { clipId: sidecar.id, title: input.title.trim(), hero: input.hero || undefined, finals: counts.finals, assists: counts.assists, visibility: input.visibility, consent: { ...input.consent, textVersion: CONSENT_TEXT_VERSION }, sizeBytes: bytes.length },
        { headers: { 'idempotency-key': crypto.randomUUID() }, signal: opts.signal });
      cloudId = created.clip.id;
      await this.uploadCover(cloudId, videoFile, opts.signal);
      const upload = new URL(created.upload.url);
      if (upload.origin !== this.serverUrl() || upload.username || upload.password || upload.pathname !== `/v1/upload/${cloudId}`) throw new CommunityError('The server returned an invalid upload address.', 'bad_url');
      const put = await this.f(created.upload.url, { method: 'PUT', redirect: 'error', headers: { 'content-type': 'video/mp4' }, body: bytes, signal: opts.signal }).catch((e) => {
        throw (e as Error).name === 'AbortError' ? new CommunityError('Cancelled.', 'cancelled') : new CommunityError('Upload failed. Check your connection and try again.', 'offline');
      });
      if (!put.ok) throw new CommunityError(((await put.json().catch(() => ({}))) as any).message ?? `Upload failed (${put.status}).`, 'upload_failed', put.status);
      const done = await this.api<{ clip: SharedClip }>('POST', `/v1/clips/${cloudId}/complete`, undefined, { signal: opts.signal });
      if (this.d.tokens.get() !== session) throw new CommunityError('Sharing cancelled.', 'cancelled');
      this.d.store.update((s) => { s.shared[sidecar.id] = { cloudId: done.clip.id, pageUrl: done.clip.pageUrl, visibility: input.visibility, auto: opts.auto }; s.withdrawn = s.withdrawn.filter((id) => id !== sidecar.id); });
      return { cloudId: done.clip.id, pageUrl: done.clip.pageUrl };
    } catch (e) {
      if (cloudId) await this.api('DELETE', `/v1/clips/${cloudId}`).catch(() => undefined); // cancel/failure leaves no cloud clip
      throw e;
    } finally {
      fs.rmSync(copy, { force: true });
    }
  }

  private cloudIdFor(localId: string): string {
    const r = this.d.store.get().shared[localId];
    if (!r) throw new CommunityError('That clip is not shared.', 'not_shared');
    return r.cloudId;
  }

  async unpublish(localId: string): Promise<void> {
    const cloudId = this.cloudIdFor(localId);
    await this.api('PATCH', `/v1/clips/${cloudId}`, { visibility: 'private' });
    this.d.store.update((s) => { if (s.shared[localId]) s.shared[localId].visibility = 'private'; });
  }

  /** Delete from the community: the server purges its stored copy; the local file is not touched. */
  async deleteShared(localId: string): Promise<void> {
    const cloudId = this.cloudIdFor(localId);
    try { await this.api('DELETE', `/v1/clips/${cloudId}`); }
    catch (e) { if (!(e instanceof CommunityError && e.status === 404)) throw e; }
    // Remember the withdrawal so auto-share does not quietly upload the same clip again.
    this.d.store.update((s) => { delete s.shared[localId]; if (!s.withdrawn.includes(localId)) s.withdrawn.push(localId); });
  }

  report(targetType: 'clip' | 'comment' | 'account', targetId: string, reason: ReportReason, note?: string) { return this.api('POST', '/v1/reports', { targetType, targetId, reason, note }); }
  block(accountId: string) { return this.api('PUT', `/v1/blocks/${encodeURIComponent(accountId)}`); }
  unblock(accountId: string) { return this.api('DELETE', `/v1/blocks/${encodeURIComponent(accountId)}`); }
}
