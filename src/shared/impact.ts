// Impact Overview: what one clip shows about your effect on the fight. It is separate from the clip
// score (src/main/scoring.ts), which ranks how highlight-worthy a clip is. Everything here comes
// from local evidence in the clip (HUD pixels and text) and is marked with how sure we are.
//
// Privacy: no player names are stored here, not even yours. Kill-feed rows keep only which team
// scored. Times are seconds from the clip's first frame.

export const IMPACT_SCHEMA = 2;
export const IMPACT_ANALYZER = 'local-v2';

/** Visual state of your ultimate icon (bottom right of the HUD). */
export type UltState = 'charging' | 'lit' | 'hidden' | 'unknown';

export interface UltSpan {
  state: UltState;
  start: number;
  end: number;
}

/** Your ultimate went from lit (ready or active) to charging. */
export interface UltUse {
  /** Possible change within the lit span, or the start of that span if no change was seen. */
  start: number;
  /** When the icon appeared to return to charging. */
  end: number;
  /** True when the lit icon also changed appearance before the transition. */
  startSeen: boolean;
  /** HUD hidden between states. This need not indicate death. */
  throughGap: boolean;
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
  /** Frames analysed per second of video. */
  fps: number;
  /** Only kills with strict, unique local kill-feed proof, in clip seconds. */
  finals: number[];
  unconfirmedKOs: number[];
  assists: number[];
  deaths: number[];
  /** Kill-feed rows that don't involve you (rows involving you are your finals/deaths above). */
  feed: FeedEntry[];
  /** Fraction of decoded samples showing the match bar. */
  hudFraction: number;
  ult: { spans: UltSpan[]; uses: UltUse[]; seenFraction: number };
  /** Text reading worked (names/hero/outcome), or why not. */
  textReading: 'on' | 'disabled' | 'failed';
  /** Problems worth telling the user, e.g. "HUD not found for most of the clip". */
  notes: string[];
  /**
   * Who you fought, from the kill feed read in this pass. Names stay in this clip's local sidecar: they are never
   * sent to an AI provider (ai-overview.ts only forwards times) or to Community.
   */
  fought?: Opponent[];
}

export interface Opponent {
  name: string;
  /** Your Finals on them (`you -> them`). */
  finals: number;
  /** Their Finals on you (`them -> you`). */
  deaths: number;
  /** KOs of theirs you took part in without a feed row of yours. */
  assists: number;
}

export type ImpactBand = 'strong' | 'helpful' | 'mixed' | 'costly' | 'not-enough-evidence';
export type Confidence = 'low' | 'medium';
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
  /** True for estimates such as a possible trade or icon change. */
  heuristic?: boolean;
}

export interface Suggestion {
  t?: number;
  text: string;
  rule: string;
}

export interface Fight {
  start: number;
  end: number;
  allyDeaths: number;
  enemyDeaths: number;
  yourFinals: number;
  yourAssists: number;
  yourDeaths: number;
  result: 'unknown';
  /** The fight may have started before or ended after the clip. */
  truncated: boolean;
  /** First event seen with sufficient lead-in. Never proof of a fight opener. */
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
  /** The per-clip Impact score, its parts, coach's read and ultimate section (see src/main/impact/score.ts). */
  v2: ImpactV2;
}

/** One sub-score. The parts add up to `ImpactV2.score` exactly. */
export interface ImpactPart {
  id: 'finals' | 'fight' | 'ultimates' | 'survival';
  label: string;
  points: number;
  /** The most this part can give, so the UI can draw it as a bar. */
  max: number;
  /** Plain-language reason, counts included. */
  detail: string;
}

export interface CoachNote {
  /** Clip seconds. */
  t: number;
  text: string;
  tone: 'good' | 'bad' | 'neutral';
}

export interface UltUseReport {
  t: number;
  /** Your Finals and assists plus allied feed rows in the window after the use. */
  teamKos: number;
  windowSec: number;
  verdict: 'paid-off' | 'some' | 'none' | 'unclear';
}

export interface UltReport {
  /** Ultimate icon states over the clip (charging / ready-or-active / HUD hidden). */
  spans: UltSpan[];
  /** Your death windows: the HUD is the death screen there. */
  dead: Array<{ start: number; end: number }>;
  uses: UltUseReport[];
  /** Seconds the icon showed ready. */
  readySec: number;
  /** Longest ready stretch that ended without a use, in seconds (0 when none). */
  heldSec: number;
  /** Deaths with the ultimate showing ready just before them. */
  diedReady: number[];
  /** The icon was readable for this fraction of the clip. */
  seen: number;
}

export interface ImpactV2 {
  /** 0 to 100. An estimate of visible participation, not a match rating. */
  score: number;
  parts: ImpactPart[];
  verdict: string;
  /** Always true: nothing here sees fight outcomes, positioning or ability use. */
  estimate: true;
  coach: CoachNote[];
  ultimate: UltReport;
  /** Things the game shows that this version cannot read, listed instead of guessed. */
  notObservable: string[];
  /** Added when the record is returned (other analysed clips on the same hero); not stored. */
  baseline?: { hero: string; average: number; clips: number };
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
  if (!r || r.schema !== IMPACT_SCHEMA || r.analyzer !== IMPACT_ANALYZER || !Number.isFinite(r.analyzedAt)) return false;
  const { evidence: e, report, ai } = r;
  const times = (ts: number[]) => Array.isArray(ts) && ts.every(Number.isFinite);
  const timed = (x: Suggestion | ImpactReason) => typeof x?.text === 'string' && (x.t === undefined || Number.isFinite(x.t));
  return !!e && Number.isFinite(e.durationSec) && e.durationSec > 0 &&
    times(e.finals) && times(e.assists) && times(e.deaths) && times(e.unconfirmedKOs) &&
    Array.isArray(e.feed) && e.feed.every((x) => Number.isFinite(x?.t)) &&
    Array.isArray(e.ult?.uses) && e.ult.uses.every((u) => Number.isFinite(u?.start) && Number.isFinite(u.end)) &&
    !!report && typeof report.headline === 'string' && Array.isArray(report.unknowns) &&
    Number.isFinite(report.v2?.score) && Array.isArray(report.v2.parts) && Array.isArray(report.v2.coach) && Array.isArray(report.v2.ultimate?.uses) &&
    Array.isArray(report.reasons) && report.reasons.every(timed) &&
    Array.isArray(report.suggestions) && report.suggestions.every(timed) &&
    Array.isArray(report.fights) && report.fights.every((f) => Number.isFinite(f?.start) && Number.isFinite(f.end) && f.result === 'unknown') &&
    (!ai || (typeof ai.overview === 'string' && Array.isArray(ai.tips)));
}
