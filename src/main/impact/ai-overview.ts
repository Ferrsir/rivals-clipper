// Optional AI write-up of an Impact Overview, through the user's own signed-in AI account (the same
// path as AI tagging). It only ever sees the structured evidence below (times, counts, team colours,
// hero, no names) plus at most three still frames, and only after the user agrees in a dialog. The
// reply is commentary: it never changes the rating, the reasons or the evidence.

import type { ImpactAiOverview, ImpactEvidence, ImpactReport } from '../../shared/impact';

export const IMPACT_AI_NOTICE =
  'This sends your signed-in AI the Impact Overview’s structured facts (event times, counts, team colours, your hero, the rating and its reasons — no player names) and up to three still images from the clip. The images can show player names or chat visible on screen. The full video and audio are not sent. The AI’s text is shown as commentary and does not change the rating.';

const MAX_FRAMES = 3;

/** Clip seconds worth showing the AI: your first death, the first ultimate, the first fight's start. */
export function overviewFrameTimes(e: ImpactEvidence, r: ImpactReport): number[] {
  const picks = [e.deaths[0], e.ult.uses[0]?.start, r.fights[0]?.start, e.finals[0]]
    .filter((t): t is number => typeof t === 'number' && Number.isFinite(t))
    .map((t) => Math.min(Math.max(0, e.durationSec - 0.2), Math.max(0, t + 0.2)));
  const out: number[] = [];
  for (const t of picks) if (!out.some((x) => Math.abs(x - t) < 1)) out.push(t);
  if (!out.length) out.push(e.durationSec / 2);
  return out.slice(0, MAX_FRAMES);
}

/** The facts sent to the AI. Deliberately excludes anything name-like. */
export function overviewFacts(e: ImpactEvidence, r: ImpactReport) {
  const s = (t: number) => Math.round(t * 10) / 10;
  return {
    hero: e.hero ?? 'unknown',
    clipSeconds: s(e.durationSec),
    yourFinals: e.finals.map(s),
    yourAssists: e.assists.map(s),
    yourDeaths: e.deaths.map(s),
    killFeed: e.feed.filter((f) => !f.beforeClip).map((f) => ({ t: s(f.t), team: f.scorer === 'ally' ? 'your team scored' : 'enemy scored' })),
    ultimateUses: e.ult.uses.map((u) => ({ start: s(u.start), end: s(u.end), startSeen: u.startSeen })),
    fights: r.fights.map((f) => ({ start: s(f.start), end: s(f.end), enemyDown: f.enemyDeaths, allyDown: f.allyDeaths, estimatedResult: f.result, partlyOutsideClip: f.truncated })),
    rating: r.band,
    confidence: r.confidence,
    reasons: r.reasons.map((x) => x.text),
    unknowns: r.unknowns,
  };
}

export function buildOverviewPrompt(e: ImpactEvidence, r: ImpactReport): string {
  return [
    'You are a concise Marvel Rivals coach. Below are facts a local, rule-based analyser extracted from one short gameplay clip, and still frames from it (in time order).',
    'Times are seconds from the start of the clip. Fight results are estimates from kill-feed colours. Anything not listed was not observed — do not assume it.',
    JSON.stringify(overviewFacts(e, r), null, 1),
    'Write an overview of at most 60 words explaining the player’s impact on the fight(s), then up to 3 concrete tips tied to timestamps. Use only the facts and what is clearly visible in the frames. Say when something is uncertain. Do not mention or guess any player names. Do not give a new score.',
    'Reply as JSON: {"overview": "...", "tips": ["...", "..."]}',
  ].join('\n\n');
}

const clean = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');

export function parseOverviewReply(json: unknown, provider: ImpactAiOverview['provider']): ImpactAiOverview {
  const j = (json && typeof json === 'object' ? json : {}) as Record<string, unknown>;
  const tips = (Array.isArray(j.tips) ? j.tips : []).map((t) => clean(t, 220)).filter(Boolean).slice(0, 3);
  const overview = clean(j.overview, 600);
  return { provider, at: Date.now(), overview, tips, ...(overview ? {} : { error: 'The AI reply had no overview.' }) };
}
