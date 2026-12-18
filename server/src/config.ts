/** Server configuration. Everything secret comes from the environment; nothing is committed. */
import path from 'node:path';

export interface ServerConfig {
  port: number;
  host: string;
  /** Public origin of this server, e.g. https://aurora.tailnet.ts.net. Used for OAuth redirect and signed URLs. */
  publicBaseUrl: string;
  dataDir: string;
  /** HMAC key for signed URLs (>= 32 chars). */
  signingSecret: string;
  maxClipBytes: number;
  maxClipSeconds: number;
  /** Per-account stored bytes (incl. reserved pending uploads). */
  quotaBytes: number;
  quotaClips: number;
  sessionTtlMs: number;
  signedUrlTtlMs: number;
  /** Accounts allowed to sign in. Entries are `provider:subject` or an email. Empty = anyone who can reach the server. */
  allowList: string[];
  /** Accounts with the owner/staff role. Same entry format. */
  admins: string[];
  /** Reports from this many distinct accounts auto-limit a clip until the owner reviews it. */
  autoLimitReports: number;
}

const num = (v: string | undefined, d: number) => (v !== undefined && v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : d);
const list = (v: string | undefined) => (v ?? '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const signingSecret = env.COMMUNITY_SIGNING_SECRET ?? '';
  if (signingSecret.length < 32) throw new Error('COMMUNITY_SIGNING_SECRET must be set to at least 32 characters (try: openssl rand -hex 32).');
  const port = num(env.COMMUNITY_PORT, 8787);
  return {
    port,
    host: env.COMMUNITY_HOST || '127.0.0.1',
    publicBaseUrl: (env.COMMUNITY_PUBLIC_URL || `http://127.0.0.1:${port}`).replace(/\/+$/, ''),
    dataDir: path.resolve(env.COMMUNITY_DATA_DIR || './community-data'),
    signingSecret,
    maxClipBytes: num(env.COMMUNITY_MAX_CLIP_MB, 100) * 1024 * 1024,
    maxClipSeconds: num(env.COMMUNITY_MAX_CLIP_SECONDS, 60),
    quotaBytes: num(env.COMMUNITY_QUOTA_MB, 1024) * 1024 * 1024,
    quotaClips: num(env.COMMUNITY_QUOTA_CLIPS, 50),
    sessionTtlMs: num(env.COMMUNITY_SESSION_DAYS, 30) * 86_400_000,
    signedUrlTtlMs: 60 * 60_000,
    allowList: list(env.COMMUNITY_ALLOW),
    admins: list(env.COMMUNITY_ADMINS),
    autoLimitReports: num(env.COMMUNITY_AUTO_LIMIT_REPORTS, 3),
  };
}
