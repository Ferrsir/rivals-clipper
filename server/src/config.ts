/** Server configuration. Everything secret comes from the environment; nothing is committed. */
import path from 'node:path';
import { COMMUNITY_PUBLIC_URL, isAllowedServerUrl, OWNER_LIMITS } from '../../src/shared/community';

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
  /** Accounts allowed to sign in. Entries are `provider:subject` or a verified email. Empty denies everyone, including staff. */
  allowList: string[];
  /** Default private beta: only a specific shared link can be opened anonymously. */
  publicDiscovery: boolean;
  /** Accounts with the owner/staff role. Same entry format. */
  admins: string[];
  /** Total stored clip bytes across all accounts (owner decision: 45 GB). */
  totalQuotaBytes: number;
  /** ffmpeg binary for thumbnails; unset = look on PATH. A missing binary falls back to a generated placeholder. */
  ffmpegPath: string;
  /** Days an account stays recoverable after the user deletes it. */
  deletionGraceDays: number;
  /** Clip-of-the-day / vote anti-gaming rules (design §3.2). */
  minVoterAccountDays: number;
  cotdMinVoters: number;
  maxVotesPerVoterPerDay: number;
  /** More votes than this on one clip in an hour stop counting (velocity cap). */
  voteVelocityPerHour: number;
  /** Uploads one account may start per rolling 24 h. */
  uploadsPerDay: number;
  /** Reports from this many distinct accounts auto-limit a clip until the owner reviews it. */
  autoLimitReports: number;
}

const num = (v: string | undefined, d: number) => (v !== undefined && v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : d);
const list = (v: string | undefined) => (v ?? '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const signingSecret = env.COMMUNITY_SIGNING_SECRET ?? '';
  if (signingSecret.length < 32) throw new Error('COMMUNITY_SIGNING_SECRET must be set to at least 32 characters (try: openssl rand -hex 32).');
  const port = num(env.COMMUNITY_PORT, 8787);
  const publicBaseUrl = env.COMMUNITY_PUBLIC_URL || COMMUNITY_PUBLIC_URL;
  if (!isAllowedServerUrl(publicBaseUrl)) throw new Error('COMMUNITY_PUBLIC_URL must be an HTTPS origin (HTTP only for loopback development).');
  return {
    port,
    host: env.COMMUNITY_HOST || '127.0.0.1',
    publicBaseUrl: new URL(publicBaseUrl).origin,
    dataDir: path.resolve(env.COMMUNITY_DATA_DIR || './community-data'),
    signingSecret,
    maxClipBytes: num(env.COMMUNITY_MAX_CLIP_MB, 100) * 1024 * 1024,
    maxClipSeconds: num(env.COMMUNITY_MAX_CLIP_SECONDS, OWNER_LIMITS.maxSharedClipSeconds),
    quotaBytes: Math.round(num(env.COMMUNITY_QUOTA_MB, OWNER_LIMITS.perUserStorageBytes / 1048576) * 1048576),
    quotaClips: num(env.COMMUNITY_QUOTA_CLIPS, 250),
    totalQuotaBytes: Math.round(num(env.COMMUNITY_TOTAL_QUOTA_GB, OWNER_LIMITS.totalStorageBytes / 1073741824) * 1073741824),
    ffmpegPath: env.COMMUNITY_FFMPEG || 'ffmpeg',
    deletionGraceDays: num(env.COMMUNITY_DELETION_GRACE_DAYS, OWNER_LIMITS.accountDeletionGraceDays),
    minVoterAccountDays: num(env.COMMUNITY_VOTE_MIN_ACCOUNT_DAYS, 3),
    cotdMinVoters: num(env.COMMUNITY_COTD_MIN_VOTERS, 3),
    maxVotesPerVoterPerDay: num(env.COMMUNITY_MAX_VOTES_PER_DAY, 3),
    voteVelocityPerHour: num(env.COMMUNITY_VOTE_VELOCITY_PER_HOUR, 40),
    uploadsPerDay: num(env.COMMUNITY_UPLOADS_PER_DAY, 20),
    sessionTtlMs: num(env.COMMUNITY_SESSION_DAYS, 30) * 86_400_000,
    signedUrlTtlMs: 60 * 60_000,
    publicDiscovery: env.COMMUNITY_PUBLIC_DISCOVERY === '1',
    allowList: list(env.COMMUNITY_ALLOW),
    admins: list(env.COMMUNITY_ADMINS),
    autoLimitReports: num(env.COMMUNITY_AUTO_LIMIT_REPORTS, 3),
  };
}
