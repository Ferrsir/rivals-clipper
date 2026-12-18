/**
 * COMMUNITY-01 Phase A contracts (docs/product/community-design-2026-12.md).
 * Types and pure rules only: no network, no storage, imported nowhere. Phase B (cross-user identity,
 * match pages, player stats) is deliberately NOT modelled here; it is blocked on NetEase's written answer.
 */

/** Master switch; flipping it does nothing today because nothing imports this module at runtime. */
export const COMMUNITY_ENABLED = false;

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

export const CONSENT_TEXT_VERSION = 'community-publish-1';
export const MAX_TITLE_LENGTH = 100;

export function validatePublishRequest(req: PublishClipRequest): string | undefined {
  if (!req.clipId) return 'Choose a clip to publish.';
  const title = req.title.trim();
  if (!title) return 'Add a title.';
  if (title.length > MAX_TITLE_LENGTH || /[\u0000-\u001f\u007f]/.test(title)) return 'Title is too long or has control characters.';
  if (req.consent.textVersion !== CONSENT_TEXT_VERSION) return 'Please review the current publishing terms.';
  if (!req.consent.ownsContent || !req.consent.understandsNamesVisible || !(req.consent.acceptedAt > 0)) {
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
} as const;

/** Vote weight in (0,1]: new accounts count less; voters who have published a clip count fully sooner. */
export function voteWeight(v: VoteInput, now: number): number {
  const age = now - v.voterAccountCreatedAt;
  if (age < COTD_RULES.minVoterAccountAgeMs) return 0;
  const ageW = Math.min(1, age / COTD_RULES.fullWeightAccountAgeMs);
  return Math.max(0.25, v.voterPublishedClips > 0 ? Math.max(ageW, 0.75) : ageW);
}

export interface CotdResult { clipId: string; score: number; distinctVoters: number }

/**
 * Community-voted Clip of the Day for votes in [dayStart, dayStart+24h). Returns undefined when no clip clears
 * the minimum, in which case the day falls back to the staff pick. Rules: no self-votes, only feed-eligible clips,
 * one vote per voter per clip, at most 3 counted votes per voter per day (earliest first), watched >= 5 s.
 * Ties: more distinct voters, then earlier publishedAt, then id (deterministic).
 */
export function rankClipOfDay(clips: CandidateClip[], votes: VoteInput[], dayStart: number): CotdResult | undefined {
  const dayEnd = dayStart + 86_400_000;
  const byId = new Map(clips.filter((c) => isFeedEligible(c)).map((c) => [c.id, c]));
  const seen = new Set<string>();
  const perVoter = new Map<string, number>();
  const tally = new Map<string, { score: number; voters: Set<string> }>();
  for (const v of [...votes].sort((a, b) => a.at - b.at || a.clipId.localeCompare(b.clipId))) {
    if (v.at < dayStart || v.at >= dayEnd || v.watchedSeconds < COTD_RULES.minWatchedSeconds) continue;
    const clip = byId.get(v.clipId);
    if (!clip || clip.ownerId === v.voterId) continue;
    const key = `${v.voterId}\u0000${v.clipId}`;
    if (seen.has(key)) continue;
    const used = perVoter.get(v.voterId) ?? 0;
    if (used >= COTD_RULES.maxVotesPerVoterPerDay) continue;
    const w = voteWeight(v, v.at);
    if (w <= 0) continue;
    seen.add(key);
    perVoter.set(v.voterId, used + 1);
    const t = tally.get(v.clipId) ?? { score: 0, voters: new Set<string>() };
    t.score += w; t.voters.add(v.voterId); tally.set(v.clipId, t);
  }
  const ranked = [...tally.entries()]
    .filter(([, t]) => t.voters.size >= COTD_RULES.minDistinctVoters)
    .map(([id, t]) => ({ clipId: id, score: Math.round(t.score * 1000) / 1000, distinctVoters: t.voters.size }))
    .sort((a, b) => b.score - a.score || b.distinctVoters - a.distinctVoters ||
      byId.get(a.clipId)!.publishedAt - byId.get(b.clipId)!.publishedAt || a.clipId.localeCompare(b.clipId));
  return ranked[0];
}

/** Community clip leaderboard row: computed only from SixStack votes/views, never from game stats. */
export interface ClipLeaderboardRow { clipId: string; hero?: string; votes: number; uniqueViews: number }

export function rankClipLeaderboard(rows: ClipLeaderboardRow[], by: 'votes' | 'views', hero?: string, limit = 20): ClipLeaderboardRow[] {
  const key = (r: ClipLeaderboardRow) => (by === 'votes' ? r.votes : r.uniqueViews);
  return rows.filter((r) => !hero || r.hero === hero)
    .sort((a, b) => key(b) - key(a) || a.clipId.localeCompare(b.clipId))
    .slice(0, Math.max(0, limit));
}

// ---------- Phase A client wiring (COM-A1..A3) ----------

/**
 * Whether the community UI/IPC is active in this build. Shipped builds keep it off (`COMMUNITY_ENABLED` is false);
 * it turns on only for a beta build, or when SIXSTACK_COMMUNITY=1 is set, AND a server URL is configured.
 */
export function communityEnabled(opts: { beta: boolean; serverUrl?: string; env?: Record<string, string | undefined> }): boolean {
  if (!opts.serverUrl || !/^https?:\/\//i.test(opts.serverUrl)) return false;
  return COMMUNITY_ENABLED || opts.beta || opts.env?.SIXSTACK_COMMUNITY === '1';
}

/** Draft consent wording (design §9); the version string changes whenever this changes. */
export const CONSENT_COPY = {
  version: CONSENT_TEXT_VERSION,
  owns: "I own this footage and any music, voice or other material in it, and I'm allowed to share it.",
  names: "I understand this video may show other players' names (for example in the kill feed), that anyone can view a Public clip, and that I can remove it at any time.",
  notice: "Publishing uploads a copy of this clip (game audio only, no microphone), its title and hero to SixStack's server. Your local file isn't changed. SixStack is not affiliated with or endorsed by NetEase or Marvel.",
  autoShare: 'Auto-share uploads a copy of your top-ranked clips under the same statements above. It is off unless you turn it on, and you can delete any shared clip at any time.',
} as const;

export interface AutoShareSettings {
  enabled: boolean;
  /** Share this many top clips (library rating, then score). */
  topX: number;
  visibility: Exclude<ClipVisibility, 'private'>;
  consent?: PublishConsent;
}
export const DEFAULT_AUTO_SHARE: AutoShareSettings = { enabled: false, topX: 3, visibility: 'unlisted' };
export const MAX_AUTO_SHARE = 50;
