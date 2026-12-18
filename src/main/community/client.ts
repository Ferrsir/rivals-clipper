/** Desktop client for the SixStack community server. Upload of a rendered/shared copy only; see publish.ts. */
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { CONSENT_TEXT_VERSION, validatePublishRequest, type ClipVisibility, type PublishConsent, type ReportReason } from '../../shared/community';
import type { ClipSidecar } from '../../shared/types';
import { CommunityStore, resolveServerUrl } from './settings';
import type { TokenStore } from './token-store';

export class CommunityError extends Error {
  constructor(message: string, public code = 'error', public status = 0) { super(message); }
}

export interface Loopback { redirectUri: string; ticket: Promise<string>; close(): void }

export interface ClientDeps {
  store: CommunityStore;
  tokens: Pick<TokenStore, 'get' | 'set' | 'clear'>;
  openExternal(url: string): void | Promise<void>;
  /** Directory for temporary share copies (never the library). */
  stagingDir: string;
  /** Make a rendered/shared copy of a library clip inside stagingDir and return its path. */
  makeShareCopy(videoFile: string, stagingDir: string): Promise<string>;
  /** Library-clip resolver: throws unless the file is a clip in the library, returns its sidecar. */
  readClip(videoFile: string): { videoFile: string; sidecar: ClipSidecar };
  fetch?: typeof fetch;
  env?: Record<string, string | undefined>;
  startLoopback?: () => Promise<Loopback>;
  now?: () => number;
}

export interface PublishInput { videoFile: string; title: string; hero?: string; visibility: 'public' | 'unlisted'; consent: PublishConsent }
export interface SharedClip { id: string; pageUrl: string; title: string; visibility: ClipVisibility; moderation?: string; moderationReason?: string; mediaUrl?: string }

export function startLoopback(timeoutMs = 5 * 60_000): Promise<Loopback> {
  return new Promise((resolveStart, rejectStart) => {
    let done: (t: string) => void = () => undefined, fail: (e: Error) => void = () => undefined;
    const ticket = new Promise<string>((res, rej) => { done = res; fail = rej; });
    ticket.catch(() => undefined);
    const server = http.createServer((req, res) => {
      const u = new URL(req.url ?? '/', 'http://127.0.0.1');
      const t = u.pathname === '/cb' ? u.searchParams.get('ticket') : null;
      res.writeHead(t ? 200 : 404, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      res.end(t ? '<!doctype html><title>SixStack</title><p>Signed in. You can close this tab and return to SixStack.</p>' : 'Not found');
      if (t) done(t);
    });
    const timer = setTimeout(() => fail(new Error('Sign-in timed out.')), timeoutMs);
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

  serverUrl(): string | undefined { return resolveServerUrl(this.d.store.get(), this.d.env); }
  signedIn(): boolean { return !!this.d.tokens.get(); }

  private async api<T = any>(method: string, p: string, body?: unknown, extra: { auth?: boolean; headers?: Record<string, string>; signal?: AbortSignal } = {}): Promise<T> {
    const base = this.serverUrl();
    if (!base) throw new CommunityError('No community server is configured.', 'no_server');
    const token = this.d.tokens.get();
    if (extra.auth !== false && !token) throw new CommunityError('Sign in to the community first.', 'signed_out');
    let res: Response;
    try {
      res = await this.f(base + p, {
        method, signal: extra.signal,
        headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(extra.auth !== false && token ? { authorization: `Bearer ${token}` } : {}), ...extra.headers },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch (e) {
      if ((e as Error).name === 'AbortError') throw new CommunityError('Cancelled.', 'cancelled');
      throw new CommunityError('Could not reach the community server. Your clips are unaffected; try again later.', 'offline');
    }
    const text = await res.text();
    let json: any; try { json = text ? JSON.parse(text) : {}; } catch { json = {}; }
    if (!res.ok) {
      if (res.status === 401 && extra.auth !== false) this.d.tokens.clear(); // expired or revoked session
      throw new CommunityError(json.message ?? `Server error (${res.status})`, json.code ?? 'error', res.status);
    }
    return json as T;
  }

  providers(): Promise<{ providers: string[] }> { return this.api('GET', '/v1/providers', undefined, { auth: false }); }
  me() { return this.api('GET', '/v1/me'); }

  async signIn(provider: string): Promise<{ account: any }> {
    const verifier = crypto.randomBytes(32).toString('base64url');
    const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
    const loop = await (this.d.startLoopback ?? startLoopback)();
    try {
      const start = await this.api<{ url: string }>('POST', '/v1/auth/start', { provider, challenge, clientRedirect: loop.redirectUri }, { auth: false });
      if (!/^https?:\/\//.test(start.url)) throw new CommunityError('The server returned an invalid sign-in address.', 'bad_url');
      await this.d.openExternal(start.url);
      const ticket = await loop.ticket;
      const out = await this.api<{ token: string; account: any }>('POST', '/v1/auth/token', { ticket, verifier }, { auth: false });
      this.d.tokens.set(out.token);
      return { account: out.account };
    } finally { loop.close(); }
  }

  async signOut(): Promise<void> {
    try { if (this.signedIn()) await this.api('DELETE', '/v1/auth/session'); } catch { /* local sign-out always succeeds */ }
    this.d.tokens.clear();
  }

  async deleteAccount(): Promise<void> {
    await this.api('DELETE', '/v1/me');
    this.d.tokens.clear();
    this.d.store.update((s) => { s.shared = {}; s.autoShare = { ...s.autoShare, enabled: false, consent: undefined }; });
  }

  async mine(): Promise<{ clips: SharedClip[]; usage: { bytes: number; n: number; quotaBytes: number; quotaClips: number } }> { return this.api('GET', '/v1/me/clips'); }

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
    if (!this.signedIn()) throw new CommunityError('Sign in to the community first.', 'signed_out');
    const { videoFile, sidecar } = this.d.readClip(input.videoFile);
    const prior = this.d.store.get().shared[sidecar.id];
    if (prior) throw new CommunityError('This clip is already shared.', 'already_shared');

    fs.mkdirSync(this.d.stagingDir, { recursive: true });
    const copy = await this.d.makeShareCopy(videoFile, this.d.stagingDir);
    // Only ever upload (or delete) a file inside the staging folder: never the library original.
    if (path.resolve(copy) === path.resolve(videoFile) || !path.resolve(copy).startsWith(path.resolve(this.d.stagingDir) + path.sep)) {
      throw new CommunityError('Refusing to upload anything but a share copy.', 'not_a_copy');
    }
    let cloudId: string | undefined;
    try {
      const bytes = fs.readFileSync(copy);
      const created = await this.api<{ clip: SharedClip; upload: { url: string } }>('POST', '/v1/clips',
        { clipId: sidecar.id, title: input.title.trim(), hero: input.hero || undefined, visibility: input.visibility, consent: { ...input.consent, textVersion: CONSENT_TEXT_VERSION }, sizeBytes: bytes.length },
        { headers: { 'idempotency-key': crypto.randomUUID() }, signal: opts.signal });
      cloudId = created.clip.id;
      const put = await this.f(created.upload.url, { method: 'PUT', headers: { 'content-type': 'video/mp4' }, body: bytes, signal: opts.signal }).catch((e) => {
        throw (e as Error).name === 'AbortError' ? new CommunityError('Cancelled.', 'cancelled') : new CommunityError('Upload failed. Check your connection and try again.', 'offline');
      });
      if (!put.ok) throw new CommunityError(((await put.json().catch(() => ({}))) as any).message ?? `Upload failed (${put.status}).`, 'upload_failed', put.status);
      const done = await this.api<{ clip: SharedClip }>('POST', `/v1/clips/${cloudId}/complete`, undefined, { signal: opts.signal });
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

  report(targetType: 'clip' | 'account', targetId: string, reason: ReportReason, note?: string) { return this.api('POST', '/v1/reports', { targetType, targetId, reason, note }); }
  block(accountId: string) { return this.api('PUT', `/v1/blocks/${encodeURIComponent(accountId)}`); }
  unblock(accountId: string) { return this.api('DELETE', `/v1/blocks/${encodeURIComponent(accountId)}`); }
}
