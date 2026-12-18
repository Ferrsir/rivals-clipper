// Impact Overview: what one clip shows about your effect on the fight. It is separate from the clip
// score (src/main/scoring.ts), which ranks how highlight-worthy a clip is. Everything here comes
// from local evidence in the clip (HUD pixels and text) and is marked with how sure we are.
//
// Privacy: no player names are stored here, not even yours. Kill-feed rows keep only which team
// scored. Times are seconds from the clip's first frame.

export const IMPACT_SCHEMA = 1;
export const IMPACT_ANALYZER = 'local-v1';

/** Visual state of your ultimate icon (bottom right of the HUD). */
export type UltState = 'charging' | 'lit' | 'hidden' | 'unknown';

export interface UltSpan {
  state: UltState;
  start: number;
  end: number;
}

/** Your ultimate went from lit (ready or active) to charging. */
export interface UltUse {
  /** Best estimate of when you pressed it; equals litFrom when no change inside the lit span was seen. */
  start: number;
  /** When the icon went back to charging (the ultimate was over). */
  end: number;
  /** True when the moment of use was seen as a change of the lit icon; false when only the end is known. */
  startSeen: boolean;
  /** You were dead (HUD hidden) between lit and charging, so this may not be a real use. */
  throughDeath: boolean;
}

/** One kill-feed row, team colours only. `ally` = your team got the elimination. */
export interface FeedEntry {
  t: number;
  scorer: 'ally' | 'enemy';
  /** Row was already on screen when the clip began, so it happened earlier. */
  beforeClip: boolean;
}

export interface ImpactEvidence {
  durationSec: number;
  /** Seconds analysed per second of video. */
  fps: number;
  /** Your eliminations, assists and deaths found by the production detector (fusion), in clip seconds. */
  finals: number[];
  assists: number[];
  deaths: number[];
  /** Kill-feed rows that don't involve you (rows involving you are your finals/deaths above). */
  feed: FeedEntry[];
  /** Kill-feed rows with the light plate the game draws for rows that involve you (your finals and deaths). */
  yourRows: number[];
  ult: { spans: UltSpan[]; uses: UltUse[]; seenFraction: number };
  hero?: string;
  outcome?: 'Victory' | 'Defeat' | 'Draw';
  /** Text reading worked (names/hero/outcome), or why not. */
  textReading: 'on' | 'disabled' | 'failed';
  /** Problems worth telling the user, e.g. "HUD not found for most of the clip". */
  notes: string[];
}

export type ImpactBand = 'decisive' | 'strong' | 'helpful' | 'neutral' | 'costly' | 'very-costly' | 'not-enough-evidence';
export type Confidence = 'low' | 'medium' | 'high';
export type ReasonKind = 'plus' | 'minus' | 'info';

export interface ImpactReason {
  kind: ReasonKind;
  /** Clip seconds the reason is about, for timeline markers. */
  t?: number;
  text: string;
  /** Points this reason added to the rating (internal heuristic, shown in "How this was worked out"). */
  points?: number;
  /** Rule that produced it, e.g. "opening-pick". */
  rule: string;
  /** True when it relies on an estimate (fight outcome, ult start) rather than something seen directly. */
  heuristic?: boolean;
}

export interface Suggestion {
  t?: number;
  text: string;
  rule: string;
}

export type FightResult = 'won' | 'lost' | 'even' | 'unclear';

export interface Fight {
  start: number;
  end: number;
  allyDeaths: number;
  enemyDeaths: number;
  yourFinals: number;
  yourAssists: number;
  yourDeaths: number;
  /** Estimated from kill-feed counts only; never from a scoreboard. */
  result: FightResult;
  /** The fight may have started before or ended after the clip. */
  truncated: boolean;
  /** Who went down first: 'you-killed' = your opening pick, 'you-died' = you were first down. */
  opening?: 'you-killed' | 'ally-killed' | 'you-died' | 'ally-died';
}

export interface ImpactReport {
  band: ImpactBand;
  confidence: Confidence;
  /** One-line plain summary. */
  headline: string;
  fights: Fight[];
  reasons: ImpactReason[];
  suggestions: Suggestion[];
  /** Things this analysis could not see; shown so nobody mistakes silence for evidence. */
  unknowns: string[];
  /** Sum of reason points; internal, used to pick the band. */
  points: number;
  /** Your finals backed by a kill-feed row that involves you; the rest are unconfirmed KOs. */
  confirmedFinals: number[];
}

/** Optional natural-language overview from the user's own AI account. Commentary only: never changes the rating. */
export interface ImpactAiOverview {
  provider: 'claude' | 'codex';
  at: number;
  overview: string;
  tips: string[];
  error?: string;
}

/** Stored in the clip sidecar under `impact`. */
export interface ImpactRecord {
  schema: typeof IMPACT_SCHEMA;
  analyzer: string;
  analyzedAt: number;
  evidence: ImpactEvidence;
  report: ImpactReport;
  ai?: ImpactAiOverview;
}

export function isCurrentImpact(v: unknown): v is ImpactRecord {
  const r = v as ImpactRecord | undefined;
  return !!r && typeof r === 'object' && r.schema === IMPACT_SCHEMA && r.analyzer === IMPACT_ANALYZER && !!r.report && !!r.evidence;
}
