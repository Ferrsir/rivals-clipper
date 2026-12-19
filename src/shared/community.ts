/**
 * COMMUNITY-01 Phase A contracts (docs/product/community-design-2026-12.md).
 * Types and pure rules only: no network, no storage. Phase B (cross-user identity,
 * match pages, player stats) is deliberately NOT modelled here; it is blocked on NetEase's written answer.
 */

/** Stable override. Beta uses the entitlement table. */
export const COMMUNITY_ENABLED = false;
export const COMMUNITY_PUBLIC_URL = 'https://aurora-server.tail56439f.ts.net:8443';

import { isFeatureEnabled } from './entitlements';

export type ClipVisibility = 'private' | 'unlisted' | 'public';
export type ModerationState = 'pending' | 'approved' | 'limited' | 'removed';
export type ReportReason = 'spam' | 'harassment' | 'cheating' | 'copyright' | 'nsfw' | 'doxxing' | 'other';

export interface PublishConsent {
  /** Version of the consent text shown; bump when the wording changes. */
  textVersion: string;
  acceptedAt: number;
  /** User confirmed they own the footage and have any music rights. */
  ownsContent: boolean;
  /** User confirmed the clip contains no other player's name they do not want shown (see ban on harvesting). */
  understandsNamesVisible: boolean;
}

export interface PublishClipRequest {
  clipId: string;
  title: string;
  hero?: string;
  visibility: Exclude<ClipVisibility, 'private'>;
  consent: PublishConsent;
}

export const CONSENT_TEXT_VERSION = 'community-publish-2';
export const MAX_TITLE_LENGTH = 100;

export function validatePublishRequest(req: PublishClipRequest): string | undefined {
  if (!req.clipId) return 'Choose a clip to publish.';
  const title = req.title.trim();
  if (!title) return 'Add a title.';
  if (title.length > MAX_TITLE_LENGTH || /[\u0000-\u001f\u007f]/.test(title)) return 'Title is too long or has control characters.';
  if (req.consent.textVersion !== CONSENT_TEXT_VERSION) return 'Please review the current publishing terms.';
  if (req.consent.ownsContent !== true || req.consent.understandsNamesVisible !== true || !Number.isFinite(req.consent.acceptedAt) || req.consent.acceptedAt <= 0) {
    return 'Confirm the publishing statements to continue.';
  }
  return undefined;
}

const VISIBILITY_NEXT: Record<ClipVisibility, ClipVisibility[]> = {
  private: ['unlisted', 'public'],
  unlisted: ['private', 'public'],
  public: ['private', 'unlisted'], // unpublishing is always allowed
};

export function canChangeVisibility(from: ClipVisibility, to: ClipVisibility): boolean {
  return VISIBILITY_NEXT[from].includes(to);
}

/** A clip is shown in feeds only when public AND approved, never merely because it is not removed. */
export function isFeedEligible(c: { visibility: ClipVisibility; moderation: ModerationState; ownerSuspended?: boolean }): boolean {
  return c.visibility === 'public' && c.moderation === 'approved' && !c.ownerSuspended;
}

export interface VoteInput { voterId: string; clipId: string; at: number; watchedSeconds: number; voterAccountCreatedAt: number; voterPublishedClips: number }
export interface CandidateClip { id: string; ownerId: string; publishedAt: number; visibility: ClipVisibility; moderation: ModerationState; ownerSuspended?: boolean }

export const COTD_RULES = {
  minVoterAccountAgeMs: 3 * 86_400_000,
  minWatchedSeconds: 5,
  maxVotesPerVoterPerDay: 3,
  minDistinctVoters: 3,
  fullWeightAccountAgeMs: 14 * 86_400_000,
};
export type CotdRules = typeof COTD_RULES;

/** Vote weight in (0,1]: new accounts count less; voters who have published a clip count fully sooner. */
export function voteWeight(v: VoteInput, now: number, rules: CotdRules = COTD_RULES): number {
  const age = now - v.voterAccountCreatedAt;
  if (age < rules.minVoterAccountAgeMs) return 0;
  const ageW = Math.min(1, age / Math.max(rules.minVoterAccountAgeMs, rules.fullWeightAccountAgeMs));
  return Math.max(0.25, v.voterPublishedClips > 0 ? Math.max(ageW, 0.75) : ageW);
}

export interface CotdResult { clipId: string; score: number; distinctVoters: number }

/**
 * Community-voted Clip of the Day for votes in [dayStart, dayStart+24h). Returns undefined when no clip clears
 * the minimum, in which case the day falls back to the staff pick. Rules: no self-votes, only feed-eligible clips,
 * one vote per voter per clip, at most 3 counted votes per voter per day (earliest first), watched >= 5 s.
 * Ties: more distinct voters, then earlier publishedAt, then id (deterministic).
 */
export function rankClipOfDay(clips: CandidateClip[], votes: VoteInput[], dayStart: number, rules: CotdRules = COTD_RULES, reactionNet: ReadonlyMap<string, number> = new Map()): CotdResult | undefined {
  const dayEnd = dayStart + 86_400_000;
  const byId = new Map(clips.filter((c) => isFeedEligible(c)).map((c) => [c.id, c]));
  const seen = new Set<string>();
  const perVoter = new Map<string, number>();
  const tally = new Map<string, { score: number; voters: Set<string> }>();
  for (const v of [...votes].sort((a, b) => a.at - b.at || a.clipId.localeCompare(b.clipId))) {
    if (v.at < dayStart || v.at >= dayEnd || v.watchedSeconds < rules.minWatchedSeconds) continue;
    const clip = byId.get(v.clipId);
    if (!clip || clip.ownerId === v.voterId) continue;
    const key = `${v.voterId}\u0000${v.clipId}`;
    if (seen.has(key)) continue;
    const used = perVoter.get(v.voterId) ?? 0;
    if (used >= rules.maxVotesPerVoterPerDay) continue;
    const w = voteWeight(v, v.at, rules);
    if (w <= 0) continue;
    seen.add(key);
    perVoter.set(v.voterId, used + 1);
    const t = tally.get(v.clipId) ?? { score: 0, voters: new Set<string>() };
    t.score += w; t.voters.add(v.voterId); tally.set(v.clipId, t);
  }
  const ranked = [...tally.entries()]
    .filter(([, t]) => t.voters.size >= rules.minDistinctVoters)
    .map(([id, t]) => ({ clipId: id, score: Math.round((t.score + (reactionNet.get(id) ?? 0)) * 1000) / 1000, distinctVoters: t.voters.size }))
    .sort((a, b) => b.score - a.score || b.distinctVoters - a.distinctVoters ||
      byId.get(a.clipId)!.publishedAt - byId.get(b.clipId)!.publishedAt || a.clipId.localeCompare(b.clipId));
  return ranked[0];
}

/** Community clip leaderboard row: computed only from SixStack votes/views, never from game stats. */
export interface ClipLeaderboardRow { clipId: string; hero?: string; votes: number; uniqueViews: number; /** Net reaction score (REACTION_WEIGHTS); added to votes when ranking by votes. */ reactionNet?: number }

export const leaderboardScore = (r: ClipLeaderboardRow, by: 'votes' | 'views') => (by === 'votes' ? r.votes + (r.reactionNet ?? 0) : r.uniqueViews);

export function rankClipLeaderboard(rows: ClipLeaderboardRow[], by: 'votes' | 'views', hero?: string, limit = 20): ClipLeaderboardRow[] {
  const key = (r: ClipLeaderboardRow) => leaderboardScore(r, by);
  return rows.filter((r) => !hero || r.hero === hero)
    .sort((a, b) => key(b) - key(a) || a.clipId.localeCompare(b.clipId))
    .slice(0, Math.max(0, limit));
}

// ---------- Phase A client wiring (COM-A1..A3) ----------

/**
 * Whether the community UI/IPC is active in this build. Shipped builds keep it off (`COMMUNITY_ENABLED` is false);
 * it turns on only for a beta build, or when SIXSTACK_COMMUNITY=1 is set, AND a server URL is configured.
 */
/**
 * The server URL carries a 30-day login token and uploads, so it must be https. Plain http is accepted only for a
 * loopback host (local development and tests); anything else is ignored as if no server were configured.
 */
export function isAllowedServerUrl(url: unknown): url is string {
  if (typeof url !== 'string') return false;
  let u: URL;
  try { u = new URL(url); } catch { return false; }
  if (u.username || u.password || u.search || u.hash || !/^\/*$/.test(u.pathname)) return false;
  if (u.protocol === 'https:') return true;
  return u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
}

export function communityEnabled(opts: { beta: boolean; serverUrl?: string; env?: Record<string, string | undefined> }): boolean {
  if (!isAllowedServerUrl(opts.serverUrl)) return false;
  return COMMUNITY_ENABLED || isFeatureEnabled('community', { beta: opts.beta }) || opts.env?.SIXSTACK_COMMUNITY === '1';
}

/** Draft consent wording (design §9); the version string changes whenever this changes. */
export const CONSENT_COPY = {
  version: CONSENT_TEXT_VERSION,
  owns: "I own this footage and any music, voice or other material in it, and I'm allowed to share it.",
  names: "I understand the video may show other players' names. Anyone with the link can watch it and see my display name, even if it is Unlisted. Public clips also appear in the feed.",
  notice: "Publishing uploads a copy of this clip (game audio only, no microphone), its title, hero and Finals count to SixStack's server. You can remove it at any time. Your local file isn't changed. SixStack is not affiliated with or endorsed by NetEase or Marvel.",
  autoShare: 'Auto-share uploads a copy of your top-ranked clips under the same statements above. It is off unless you turn it on, and you can delete any shared clip at any time.',
} as const;

export interface AutoShareSettings {
  enabled: boolean;
  /** Share this many top clips (library rating, then score). */
  topX: number;
  visibility: Exclude<ClipVisibility, 'private'>;
  consent?: PublishConsent;
}
/** Owner decision (2026-12-17): off by default, top 5, Unlisted. */
export const DEFAULT_AUTO_SHARE: AutoShareSettings = { enabled: false, topX: 5, visibility: 'unlisted' };
export const MAX_AUTO_SHARE = 50;

// ---------- Phase A part 2: feed, engagement, accounts ----------

const GB = 1024 * 1024 * 1024;
/** Owner decisions (2026-12-17). The server reads these as config defaults; env vars can override them. */
export const OWNER_LIMITS = {
  totalStorageBytes: 45 * GB,
  perUserStorageBytes: 5 * GB,
  autoShareTopX: 5,
  maxSharedClipSeconds: 60,
  accountDeletionGraceDays: 30,
} as const;

export const FEED_SORTS = ['new', 'top_day', 'top_week'] as const;
export type FeedSort = (typeof FEED_SORTS)[number];
export const LEADERBOARD_SCOPES = ['day', 'week', 'all'] as const;
export type LeaderboardScope = (typeof LEADERBOARD_SCOPES)[number];

/** Small fixed reaction set (design §1.4): icons/words, no free emoji. */
export const REACTION_KINDS = ['hype', 'gg', 'l'] as const;
export type ReactionKind = (typeof REACTION_KINDS)[number];
export const REACTION_LABELS: Record<ReactionKind, string> = { hype: 'HYPE', gg: 'GG', l: 'L' };
/**
 * How reactions move rankings (Top today / Top this week, community Clip of the Day, vote leaderboards): HYPE and GG add,
 * L subtracts (it is a downvote). A vote is worth up to 1; reactions are cheaper to give so they are worth less, and one L
 * cancels one HYPE. A reaction on your own clip never counts.
 */
export const REACTION_WEIGHTS: Record<ReactionKind, number> = { hype: 0.5, gg: 0.25, l: -0.5 };

export const MAX_COMMENT_LENGTH = 300;
export const MAX_BIO_LENGTH = 200;
/** Minimum age to create an account; counsel confirms 13 vs 16 (design §7). */
export const MIN_AGE = 13;
export const TERMS_VERSION = 'community-terms-1';

const BAD_WORDS = ['fuck', 'shit', 'cunt', 'nigger', 'nigga', 'faggot', 'rape', 'nazi', 'hitler'];
/** Display-name rule shared by the form (instant feedback) and the server (authoritative). Returns a problem or undefined. */
export function validateDisplayName(name: unknown): string | undefined {
  if (typeof name !== 'string') return 'Choose a display name.';
  const n = name.trim();
  if (!/^[A-Za-z0-9_.-]{3,24}$/.test(n)) return 'Use 3-24 letters, numbers, dot, dash or underscore.';
  const flat = n.toLowerCase().replace(/[0@]/g, 'o').replace(/[1!]/g, 'i').replace(/3/g, 'e').replace(/[$5]/g, 's').replace(/[^a-z]/g, '');
  if (BAD_WORDS.some((w) => flat.includes(w))) return 'Please choose a different display name.';
  return undefined;
}

/** Optional in-game name the user types about themselves; private, never shown to other users. */
export function validateGameUsername(v: unknown): string | undefined {
  if (v === undefined || v === '') return undefined;
  if (typeof v !== 'string' || v.trim().length > 40 || /[\u0000-\u001f\u007f<>]/.test(v)) return 'That Marvel Rivals username is not valid (up to 40 characters).';
  return undefined;
}

export const SIGN_IN_ERRORS: Record<string, string> = {
  not_allowed: 'This account is not on the private beta list yet. Ask the owner to add you, then try again.',
  cancelled: 'Sign-in was cancelled. You can try again whenever you like.',
  expired: 'That sign-in link expired. Start again from SixStack.',
  provider: 'The sign-in provider rejected the request. Try again, or use the other provider.',
  suspended: 'This account is suspended.',
};

// ---------- Feed v2: titles and counts shown on cards ----------

/** Plural-aware "1 Final" / "4 Assists". */
const countLabel = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * The Finals / Assists a clip shows in the community. Takes whatever the clip file records: explicit `finals` / `assists`
 * numbers win, otherwise the kill and assist events. The server stores what the client sends and does not verify it.
 */
export function clipCounts(c: { events?: Array<{ type: string }>; finals?: unknown; assists?: unknown }): { finals: number; assists: number } {
  const events = Array.isArray(c.events) ? c.events : [];
  const n = (v: unknown, type: string) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.min(99, Math.floor(v)) : Math.min(99, events.filter((e) => e && e.type === type).length));
  return { finals: n(c.finals, 'kill'), assists: n(c.assists, 'assist') };
}

/** "1 Final · 4 Assists"; zero parts are left out, and nothing is shown when both are zero or unknown. */
export function countsText(finals: number | null | undefined, assists: number | null | undefined): string {
  return [finals ? countLabel(finals, 'Final', 'Finals') : '', assists ? countLabel(assists, 'Assist', 'Assists') : ''].filter(Boolean).join(' · ');
}

/** Default share title, e.g. "Deadpool · 1 Final · 2 Assists". The sharer can edit it. */
export function defaultShareTitle(c: { hero?: string; events?: Array<{ type: string }>; finals?: unknown; assists?: unknown; userDetails?: { title?: string } }): string {
  const own = c.userDetails?.title?.trim();
  if (own) return own.slice(0, MAX_TITLE_LENGTH);
  const { finals, assists } = clipCounts(c);
  const parts = [c.hero?.trim() || '', countsText(finals, assists)].filter(Boolean);
  return (parts.join(' · ') || 'Highlight').slice(0, MAX_TITLE_LENGTH);
}
