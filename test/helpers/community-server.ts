/** Test harness: real HTTP server on a random port, temp data dir, and a local FAKE OAuth provider (tests only). */
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../../server/src/app';
import { loadConfig, type ServerConfig } from '../../server/src/config';
import { openDb } from '../../server/src/db';
import type { OAuthProvider } from '../../server/src/oauth';
import { Storage } from '../../server/src/storage';
import type { Thumbnailer } from '../../server/src/thumb';

/** Writes a tiny valid-looking JPEG without ffmpeg, so thumbnails are testable everywhere. */
export const fakeThumbnailer: Thumbnailer = async (_video, out) => { fs.writeFileSync(out, Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0, 0xff, 0xd9])); return true; };

/** code = `fake:<subject>:<name>[:<email>]`; there is no network and no secret. */
export const fakeProvider: OAuthProvider = {
  id: 'fake',
  authorizeUrl: ({ state, redirectUri }) => `https://fake.invalid/authorize?state=${state}&redirect_uri=${encodeURIComponent(redirectUri)}`,
  async exchange({ code }) {
    const [tag, subject, name, email] = code.split(':');
    if (tag !== 'fake' || !subject) throw new Error('bad code');
    return { subject, name, email };
  },
};

export function mp4(seconds: number, padBytes = 0): Buffer {
  const box = (type: string, ...parts: Buffer[]) => { const body = Buffer.concat(parts); const h = Buffer.alloc(8); h.writeUInt32BE(8 + body.length); h.write(type, 4, 'latin1'); return Buffer.concat([h, body]); };
  const mvhd = Buffer.alloc(100); mvhd.writeUInt32BE(1000, 12); mvhd.writeUInt32BE(Math.round(seconds * 1000), 16);
  return Buffer.concat([box('ftyp', Buffer.from('isom\0\0\0\0isom', 'latin1')), box('moov', box('mvhd', mvhd)), box('mdat', Buffer.alloc(padBytes + 16, 1))]);
}

export interface Harness {
  base: string; dir: string; config: ServerConfig; clock: { t: number };
  app: ReturnType<typeof createApp>; storage: Storage; db: ReturnType<typeof openDb>;
  call(method: string, path: string, opts?: { token?: string; body?: unknown; headers?: Record<string, string> }): Promise<{ status: number; json: any; headers: Headers; text: string }>;
  signIn(subject: string, name?: string, email?: string, opts?: { setup?: boolean }): Promise<{ token: string; id: string }>;
  setup(token: string, over?: Record<string, unknown>): Promise<{ status: number; json: any }>;
  publish(token: string, over?: Record<string, unknown>, video?: Buffer): Promise<{ id: string; res: any }>;
  consent(): Record<string, unknown>;
  /** Make an account look `days` old (test-only direct DB edit). */
  age(accountId: string, days: number): void;
  close(): Promise<void>;
}

export async function harness(env: Record<string, string> = {}, extra: { thumbnailer?: Thumbnailer | null } = {}): Promise<Harness> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'community-test-'));
  const config = loadConfig({ COMMUNITY_SIGNING_SECRET: 'x'.repeat(40), COMMUNITY_DATA_DIR: dir, COMMUNITY_ALLOW: 'fake:x,fake:me', COMMUNITY_PUBLIC_DISCOVERY: '1', ...env });
  const clock = { t: 1_800_000_000_000 };
  const db = openDb(path.join(dir, 'c.sqlite'));
  const storage = new Storage(dir, config.signingSecret);
  const server = http.createServer();
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  config.publicBaseUrl = base;
  const app = createApp({ config, db, storage, providers: [fakeProvider], now: () => clock.t, thumbnailer: extra.thumbnailer === null ? undefined : (extra.thumbnailer ?? fakeThumbnailer) });
  server.on('request', app.handler);

  const call: Harness['call'] = async (method, p, opts = {}) => {
    const isRaw = Buffer.isBuffer(opts.body);
    const res = await fetch(p.startsWith('http') ? p : base + p, {
      method, redirect: 'manual',
      headers: { ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}), ...(opts.body !== undefined && !isRaw ? { 'content-type': 'application/json' } : {}), ...opts.headers },
      body: opts.body === undefined ? undefined : isRaw ? (opts.body as Buffer) : JSON.stringify(opts.body),
    });
    const text = await res.text();
    let json: any; try { json = JSON.parse(text); } catch { /* html */ }
    return { status: res.status, json, headers: res.headers, text };
  };

  const h: Harness = {
    base, dir, config, clock, app, storage, db, call,
    setup: (token, over = {}) => call('POST', '/v1/me/setup', { token, body: { displayName: 'player', ageConfirmed: true, acceptTerms: true, acceptPrivacy: true, termsVersion: 'community-terms-1', ...over } }),
    async signIn(subject, name = subject, email, opts = {}) {
      // Tests without an explicit access policy invite their synthetic fixture accounts individually.
      if (env.COMMUNITY_ALLOW === undefined) config.allowList.push('fake:' + subject.toLowerCase());
      const verifier = crypto.randomBytes(32).toString('base64url');
      const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
      const start = await call('POST', '/v1/auth/start', { body: { provider: 'fake', challenge, clientRedirect: 'http://127.0.0.1:5555/cb' } });
      const cb = await call('GET', `/v1/auth/callback?code=${encodeURIComponent(['fake', subject, name, email].filter(Boolean).join(':'))}&state=${start.json.state}`);
      if (cb.status !== 302) throw new Error('callback failed: ' + cb.text);
      const back = new URL(cb.headers.get('location')!);
      const ticket = back.searchParams.get('ticket');
      if (!ticket) throw new Error('callback failed: ' + back.searchParams.get('error'));
      const tok = await call('POST', '/v1/auth/token', { body: { ticket, verifier } });
      if (tok.status !== 200) throw new Error('token failed: ' + tok.text);
      // Most tests want a finished account; the account-creation tests pass { setup: false }.
      if (opts.setup !== false && !tok.json.account.setupDone) {
        const displayName = name.length >= 3 ? name : name + 'user';
        const done = await h.setup(tok.json.token, { displayName });
        if (done.status !== 201) throw new Error('setup failed: ' + JSON.stringify(done.json));
      }
      return { token: tok.json.token, id: tok.json.account.id };
    },
    age: (id, days) => { db.prepare('UPDATE accounts SET created_at=? WHERE id=?').run(clock.t - days * 86_400_000, id); },
    consent: () => ({ textVersion: 'community-publish-2', acceptedAt: clock.t, ownsContent: true, understandsNamesVisible: true }),
    async publish(token, over = {}, video = mp4(10)) {
      const res = await call('POST', '/v1/clips', { token, body: { clipId: 'local-1', title: 'Triple kill', hero: 'Storm', visibility: 'public', consent: h.consent(), sizeBytes: video.length, ...over } });
      if (res.status !== 201) return { id: '', res };
      const up = await fetch(res.json.upload.url, { method: 'PUT', headers: { 'content-type': 'video/mp4' }, body: video });
      if (up.status !== 204) return { id: res.json.clip.id, res: { status: up.status, json: await up.json() } };
      const done = await call('POST', `/v1/clips/${res.json.clip.id}/complete`, { token });
      return { id: res.json.clip.id, res: done };
    },
    close: () => new Promise((r) => { db.close(); server.close(() => { fs.rmSync(dir, { recursive: true, force: true }); r(); }); server.closeAllConnections(); }),
  };
  return h;
}
