/**
 * Single place that decides which features a build unlocks (owner decision 2026-12-17).
 * - beta builds: every feature, including the Pro candidates, for beta testers.
 * - shipped stable builds: unchanged. `stable` records what a stable build does TODAY (nothing is gated yet,
 *   so every existing feature is on and community / not-yet-built features are off). A test pins this table so a
 *   change to stable behaviour is a deliberate edit here, never a side effect.
 * Nothing here is billing: there is no payment system and no price. "Pro candidate" only means the product brief
 * lists it as a possible paid feature (docs/product/master-product-brief.md, Studio Pro).
 */
export type FeatureId =
  | 'local-recording' | 'library' | 'local-scoring' | 'studio-basic'
  | 'ai-editing' | 'auto-montage' | 'vertical-crop' | 'beat-sync' | 'premium-templates'
  | 'batch-creation' | 'advanced-content' | 'enhanced-edit-controls' | 'higher-ai-limits' | 'creator-analytics'
  | 'community' | 'community-storage' | 'local-kill-feed-evidence';

export interface FeatureInfo {
  id: FeatureId;
  label: string;
  description: string;
  /** free: part of the free product. pro-candidate: listed as a possible paid feature in the brief. */
  tier: 'free' | 'pro-candidate';
  /** Implemented in this repository today (a beta unlocking a feature that does not exist unlocks nothing). */
  exists: boolean;
  /** Available in a shipped stable build today. */
  stable: boolean;
}

export const FEATURES: readonly FeatureInfo[] = [
  { id: 'local-recording', label: 'Local recording and auto-clips', description: 'Built-in recorder, kill detection and clip saving.', tier: 'free', exists: true, stable: true },
  { id: 'library', label: 'Library', description: 'Browse, rate, favorite, title and search your clips.', tier: 'free', exists: true, stable: true },
  { id: 'local-scoring', label: 'Local scoring', description: 'Highlight scores and tags computed on your PC.', tier: 'free', exists: true, stable: true },
  { id: 'studio-basic', label: 'Basic Studio', description: 'Edit clips into a reel and export.', tier: 'free', exists: true, stable: true },
  { id: 'ai-editing', label: 'Advanced AI editing', description: 'Prompt-driven gameplay editing with your signed-in AI account.', tier: 'pro-candidate', exists: true, stable: true },
  { id: 'auto-montage', label: 'Automatic montage', description: 'Picks and orders moments for a montage.', tier: 'pro-candidate', exists: true, stable: true },
  { id: 'vertical-crop', label: 'Intelligent vertical cropping', description: 'Face/gameplay tracking crop for 9:16 video.', tier: 'pro-candidate', exists: true, stable: true },
  { id: 'beat-sync', label: 'Music and beat synchronization', description: 'Cuts aligned to a track\'s beats and drop.', tier: 'pro-candidate', exists: true, stable: true },
  { id: 'premium-templates', label: 'Premium editing templates', description: 'Reference-style edit presets.', tier: 'pro-candidate', exists: true, stable: true },
  { id: 'batch-creation', label: 'Batch video creation', description: 'Make several videos in one go. Not built yet.', tier: 'pro-candidate', exists: false, stable: false },
  { id: 'advanced-content', label: 'Advanced content generation', description: 'Captions, titles and descriptions beyond the basics. Partly built.', tier: 'pro-candidate', exists: true, stable: true },
  { id: 'enhanced-edit-controls', label: 'Enhanced editing controls', description: 'Timeline hand edits, tracks and overlays.', tier: 'pro-candidate', exists: true, stable: true },
  { id: 'higher-ai-limits', label: 'Higher AI usage limits', description: 'No app-side AI cap in beta. Not built yet (no quota system exists).', tier: 'pro-candidate', exists: false, stable: false },
  { id: 'creator-analytics', label: 'Creator analytics', description: 'Views/votes on your shared clips are visible in the Community tab; deeper analytics are not built.', tier: 'pro-candidate', exists: false, stable: false },
  { id: 'community', label: 'Community sharing', description: 'Share clips, feed, reactions, comments, votes, Clip of the Day, leaderboards. Needs a server and your consent.', tier: 'free', exists: true, stable: false },
  { id: 'community-storage', label: 'Community hosting allowance', description: 'Up to 5 GB of your shared clips on the beta server.', tier: 'pro-candidate', exists: true, stable: false },
  { id: 'local-kill-feed-evidence', label: 'Local kill-feed text evidence', description: 'Reads the kill feed on your screen to explain final hits. Stays on this PC; needs the beta consent screen.', tier: 'free', exists: true, stable: false },
];

export interface BuildInfo { beta: boolean }

export function isFeatureEnabled(id: FeatureId, build: BuildInfo): boolean {
  const f = FEATURES.find((x) => x.id === id);
  if (!f) return false;
  return build.beta ? f.exists : f.stable;
}

export interface FeatureView extends FeatureInfo { unlocked: boolean }

export function entitlementsFor(build: BuildInfo): { beta: boolean; features: FeatureView[]; proCandidatesUnlocked: FeatureView[] } {
  const features = FEATURES.map((f) => ({ ...f, unlocked: isFeatureEnabled(f.id, build) }));
  return { beta: build.beta, features, proCandidatesUnlocked: features.filter((f) => f.tier === 'pro-candidate' && f.unlocked) };
}

/**
 * Settings a beta build starts with on a fresh install: community stays opt-in (needs a server URL, sign-in and
 * the publishing consent boxes) and the kill-feed OCR evidence setting is on, but nothing runs before the beta
 * consent screen is accepted (main.ts waits for `diagnostics.accepted`).
 */
export function betaDefaultSettings(): { localScreenEvidence: true } {
  return { localScreenEvidence: true };
}
