// Impact describes visible participation in a clip. The highlight score, match outcome,
// hero, identities and AI commentary are deliberately absent from the inputs.
import { buildV2 } from './score';
import type { Fight, ImpactBand, ImpactEvidence, ImpactReason, ImpactReport, Suggestion } from '../../shared/impact';

const GAP = 7;
const EDGE = 2.5;
const TRADE = 3;
type Moment = { t: number; kind: 'final' | 'assist' | 'death' | 'ally' | 'enemy' };

/** Approximate exchanges. The colours label feed rows, never the winner of a fight. */
export function segmentFights(e: ImpactEvidence): Fight[] {
  const moments: Moment[] = e.feed.filter((f) => !f.beforeClip).map((f) => ({ t: f.t, kind: f.scorer }));
  for (const t of e.finals) moments.push({ t, kind: 'final' });
  for (const t of e.assists) moments.push({ t, kind: 'assist' });
  for (const t of e.deaths) moments.push({ t, kind: 'death' });
  const groups: Moment[][] = [];
  for (const m of moments.sort((a, b) => a.t - b.t)) {
    const last = groups.at(-1);
    if (last && m.t - last.at(-1)!.t <= GAP) last.push(m);
    else groups.push([m]);
  }
  return groups.map((g) => {
    const first = g[0], start = first.t, end = g.at(-1)!.t;
    const count = (kind: Moment['kind']) => g.filter((m) => m.kind === kind).length;
    const yourFinals = count('final'), yourDeaths = count('death');
    const clippedStart = start < EDGE || (start < GAP && e.feed.some((f) => f.beforeClip));
    // An existing feed, an ambiguous earlier KO or simultaneous events obscure the order.
    const ordered = !clippedStart && e.hudFraction >= 0.5 && g.length > 1 && g[1].t - start >= 0.5 &&
      !e.unconfirmedKOs.some((t) => t >= start - GAP && t <= start + 0.5);
    return {
      start, end, yourFinals, yourDeaths, yourAssists: count('assist'),
      allyDeaths: count('enemy') + yourDeaths, enemyDeaths: count('ally') + yourFinals,
      result: 'unknown', truncated: clippedStart || end > e.durationSec - EDGE,
      opening: !ordered ? undefined : first.kind === 'final' ? 'you-killed' : first.kind === 'death' ? 'you-died' :
        first.kind === 'ally' ? 'ally-killed' : first.kind === 'enemy' ? 'ally-died' : undefined,
    };
  });
}

const count = (n: number, word: string) => n + ' ' + word + (n === 1 ? '' : 's');

export function buildReport(e: ImpactEvidence): ImpactReport {
  const fights = segmentFights(e);
  const reasons: ImpactReason[] = [];
  const suggestions: Suggestion[] = [];
  const unknowns = [
    'Fight outcome, objective control and alive counts are unknown. Feed rows can be missed or repeated.',
    'The icon alone cannot establish ultimate use or value. Healing, protection and space created are not measured.',
    'Opponent identities, heroes and scoreboard stats are excluded.',
  ];
  if (fights.some((f) => f.truncated)) unknowns.push('An exchange may extend beyond the clip.');
  if (e.textReading !== 'on') unknowns.push('Text reading was off. New final hits require an exact player match in the local feed.');
  if (e.ult.seenFraction < 0.5) unknowns.push('The ultimate icon was unclear in most samples.');
  unknowns.push(...e.notes);

  for (const t of e.deaths) {
    const early = fights.some((f) => f.start === t && f.opening === 'you-died');
    reasons.push({ t, kind: 'minus', points: -3, rule: 'death', text: early ?
      'Death was the first event detected in this exchange.' : 'Death detected.' });
    const trade = e.finals.find((k) => Math.abs(k - t) <= TRADE);
    if (trade !== undefined) {
      reasons.push({ t, kind: 'info', heuristic: true, rule: 'possible-trade',
        text: `Possible trade. A final hit was ${Math.abs(trade - t).toFixed(1)}s from this death.` });
    }
    suggestions.push({ t, rule: 'review-death', text: trade !== undefined ?
      'Replay the exchange. Was there a route back to cover after committing?' :
      'Pause just before the death. Identify the nearest cover and check whether a support could still see you.' });
  }
  for (const u of e.ult.uses) {
    const t = u.startSeen && !u.throughGap ? u.start : u.end;
    const nearby = [...e.finals, ...e.assists].filter((x) => x >= t && x <= t + 3).length;
    reasons.push({ t, kind: 'info', heuristic: true, rule: 'icon-change',
      text: u.throughGap ? 'Icon changed across a gap in the HUD. Timing is unclear.' :
        'Ultimate icon changed and appeared to recharge.' + (nearby ? ` Detected ${count(nearby, 'final or assist')} within 3s.` : '') });
    if (!u.throughGap) suggestions.push({ t, rule: 'review-ultimate',
      text: 'If you used your ultimate here, check who was in range and whether it protected a teammate or opened space.' });
  }
  for (const t of e.finals) {
    const early = fights.some((f) => f.start === t && f.opening === 'you-killed');
    reasons.push({ t, kind: 'plus', rule: 'final', points: 3, text: early ?
      'Your feed-confirmed final hit was the first event detected in this exchange.' : 'Final hit backed by your kill-feed row.' });
    suggestions.push({ t, rule: 'review-final', text: 'Check your team’s position after the pick. Could you pressure the objective together before chasing another target?' });
  }
  for (const t of e.assists) {
    reasons.push({ t, kind: 'plus', rule: 'assist', points: 1.5, text: 'Assist detected.' });
    suggestions.push({ t, rule: 'review-assist', text: 'Replay the lead-up to the assist. Look for the angle or ability that let you focus the same target as a teammate.' });
  }
  for (const t of e.unconfirmedKOs) {
    reasons.push({ t, kind: 'info', rule: 'ko-unconfirmed', text: 'KO signal only. No proof of a final hit or assist.' });
  }
  if (e.unconfirmedKOs.length) {
    const recent = e.feed.find((row) => !row.beforeClip && row.scorer === 'enemy' &&
      e.unconfirmedKOs.some((t) => t > row.t && t - row.t <= TRADE));
    if (recent) suggestions.push({ t: recent.t, rule: 'review-spacing',
      text: 'An enemy feed row appeared within 3s before a KO signal. Check which allies were still in position to follow you.' });
    else suggestions.push({ t: e.unconfirmedKOs[0], rule: 'review-ko',
      text: 'Check the left side of the kill-feed row for your name. If a teammate finished the target, review how you timed your follow-up.' });
  }
  for (const f of fights) {
    if (f.enemyDeaths + f.allyDeaths < 2) continue;
    reasons.push({ t: f.start, kind: 'info', rule: 'exchange', heuristic: true,
      text: `Through ${f.end.toFixed(1)}s, detected ${f.enemyDeaths} enemy and ${f.allyDeaths} allied deaths. Outcome unknown.` });
  }

  const points = reasons.reduce((sum, r) => sum + (r.points ?? 0), 0);
  const supported = e.finals.length + e.assists.length + e.deaths.length;
  const band: ImpactBand = !supported ? 'not-enough-evidence' :
    points >= 6 ? 'strong' : points > 0 ? 'helpful' : points < 0 ? 'costly' : 'mixed';
  const confidence = supported >= 2 && !e.unconfirmedKOs.length && e.hudFraction >= 0.75 &&
    !e.notes.length && fights.some((f) => !f.truncated && f.yourFinals + f.yourAssists + f.yourDeaths >= 2)
    ? 'medium' : 'low';
  const counts = [count(e.finals.length, 'final hit'), count(e.assists.length, 'assist'), count(e.deaths.length, 'death')];
  if (e.unconfirmedKOs.length) counts.push(count(e.unconfirmedKOs.length, 'unconfirmed KO'));
  const headline = supported ? counts.join(' · ') :
    e.unconfirmedKOs.length ? count(e.unconfirmedKOs.length, 'unconfirmed KO') + '. Your role in the elimination is unclear.' :
      'No personal final hit, assist or death could be established in this clip.';
  const byTime = (a: { t?: number }, b: { t?: number }) => (a.t ?? 0) - (b.t ?? 0);
  const tips = suggestions.filter((s, i) => suggestions.findIndex((x) => x.rule === s.rule) === i).slice(0, 4);
  return { band, confidence, headline, fights, reasons: reasons.sort(byTime), suggestions: tips.sort(byTime), unknowns, points, v2: buildV2(e, { fights }) };
}
