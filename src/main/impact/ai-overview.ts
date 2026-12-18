// Optional, explicitly consented text-only commentary. Never forward raw sidecar fields,
// names, free text, files, screenshots or the clip. Ignore provider-suggested ratings.
import type { ImpactAiOverview, ImpactEvidence } from '../../shared/impact';

export const IMPACT_AI_NOTICE =
  'Send event times for confirmed final hits, assists, deaths and possible ultimate icon changes to your selected AI provider? No names, frames, audio or video are sent. Its commentary may be wrong and does not change the local rating.';

export function overviewFacts(e: ImpactEvidence) {
  const times = (values: number[]) => values.filter(Number.isFinite).map((t) => Math.round(t * 10) / 10);
  return {
    finalHits: times(e.finals),
    assists: times(e.assists),
    deaths: times(e.deaths),
    possibleIconChanges: times(e.ult.uses.filter((u) => !u.throughGap).map((u) => u.startSeen ? u.start : u.end)),
  };
}

export function buildOverviewPrompt(e: ImpactEvidence): string {
  return [
    'Write a short review of one Marvel Rivals clip. The only observations are local detector times in seconds.',
    JSON.stringify(overviewFacts(e)),
    'Summarize detected events in at most 60 words. Give up to three timestamped review questions.',
    'Never infer cause, positioning, fight results, ability use or value. Missing events are unknown. Do not mention or guess any player names. Do not give a score.',
    'Reply as JSON: {"overview": "...", "tips": ["...", "..."]}',
  ].join('\n');
}

const clean = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');

export function parseOverviewReply(json: unknown, provider: ImpactAiOverview['provider']): ImpactAiOverview {
  const j = (json && typeof json === 'object' ? json : {}) as Record<string, unknown>;
  const tips = (Array.isArray(j.tips) ? j.tips : []).map((t) => clean(t, 220)).filter(Boolean).slice(0, 3);
  const overview = clean(j.overview, 600);
  return { provider, at: Date.now(), overview, tips, ...(overview ? {} : { error: 'The AI reply had no overview.' }) };
}
