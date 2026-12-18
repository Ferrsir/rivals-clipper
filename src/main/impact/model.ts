// Impact model v1: rule-based, separate from the clip score. Turns clip evidence into fights, a
// rating band, a confidence, "why" reasons tied to timestamps, and coaching suggestions.
//
// Every number here is a heuristic chosen by hand (2026-12-17), not fitted to labelled clips.
// Reasons that rely on an estimate are marked `heuristic`, and confidence is capped at "medium"
// until the rules are validated against human-rated clips (see docs/product/impact-overview-2026-12.md).

import type { Confidence, Fight, FightResult, ImpactBand, ImpactEvidence, ImpactReason, ImpactReport, Suggestion, UltSpan, UltState } from '../../shared/impact';

export const RULES = {
  /** Eliminations further apart than this belong to different fights. */
  fightGapSec: 7,
  /** A fight closer than this to the clip's start or end may be cut off. */
  edgeSec: 2.5,
  final: 3,
  openingPick: 2,
  /** A final after the enemy already lost this many players in the fight (and you lead) is cleanup. */
  cleanupAfter: 3,
  cleanupFinal: 1.5,
  assist: 1.5,
  death: -3,
  openingDeath: -2,
  /** Your final within this many seconds of your death means you traded. */
  tradeSec: 3,
  traded: 1,
  ultValue: 3,
  ultTeamValue: 1.5,
  ultNoValue: -2,
  /** When only the end of an ultimate is seen, assume it started this long before. */
  ultAssumedSec: 6,
  diedWithUlt: -2,
  diedWithUltProbable: -1,
  wonFightContributed: 1,
  /** Confidence never goes above this until the rules are validated on labelled clips. */
  maxConfidence: 'medium' as Confidence,
};

const fmt = (t: number) => `${t.toFixed(1)}s`;
const BAND_LABEL: Record<ImpactBand, string> = {
  decisive: 'Decisive', strong: 'Strong', helpful: 'Helpful', neutral: 'Limited', costly: 'Costly', 'very-costly': 'Very costly', 'not-enough-evidence': 'Not enough evidence',
};
export const bandLabel = (b: ImpactBand) => BAND_LABEL[b];

type Down = { t: number; side: 'enemy' | 'ally'; you: boolean };

export function ultStateAt(spans: UltSpan[], t: number): UltState {
  return spans.find((s) => t >= s.start && t < s.end)?.state ?? 'unknown';
}

/** The first known (lit/charging) state after `t`. */
function nextKnownState(spans: UltSpan[], t: number): UltState | undefined {
  return spans.find((s) => s.start > t && (s.state === 'lit' || s.state === 'charging'))?.state;
}

/** Finals backed by a feed row that involves you (or all finals when the feed could not be read at all). */
export function confirmedFinals(e: ImpactEvidence): number[] {
  if (e.feed.length + e.yourRows.length === 0) return e.finals;
  return e.finals.filter((t) => e.yourRows.some((r) => r >= t - 2.5 && r <= t + 2));
}

export function segmentFights(e: ImpactEvidence): { fights: Fight[]; downs: Down[][] } {
  const downs: Down[] = [
    ...confirmedFinals(e).map((t) => ({ t, side: 'enemy' as const, you: true })),
    ...e.feed.filter((f) => !f.beforeClip).map((f) => ({ t: f.t, side: f.scorer === 'ally' ? 'enemy' as const : 'ally' as const, you: false })),
    ...e.deaths.map((t) => ({ t, side: 'ally' as const, you: true })),
  ].sort((a, b) => a.t - b.t);
  const groups: Down[][] = [];
  for (const d of downs) {
    const g = groups[groups.length - 1];
    if (g && d.t - g[g.length - 1].t <= RULES.fightGapSec) g.push(d);
    else groups.push([d]);
  }
  const earlyFeed = e.feed.some((f) => f.beforeClip);
  const fights = groups.map((g): Fight => {
    const start = g[0].t, end = g[g.length - 1].t;
    const enemyDeaths = g.filter((d) => d.side === 'enemy').length;
    const allyDeaths = g.filter((d) => d.side === 'ally').length;
    const diff = enemyDeaths - allyDeaths;
    const result: FightResult = enemyDeaths + allyDeaths < 2 ? 'unclear' : diff >= 2 ? 'won' : diff <= -2 ? 'lost' : 'even';
    const first = g[0];
    return {
      start, end, enemyDeaths, allyDeaths,
      yourFinals: g.filter((d) => d.you && d.side === 'enemy').length,
      yourAssists: e.assists.filter((t) => t >= start - 2 && t <= end + 2).length,
      yourDeaths: g.filter((d) => d.you && d.side === 'ally').length,
      result,
      truncated: start < RULES.edgeSec || end > e.durationSec - RULES.edgeSec || (earlyFeed && start < RULES.fightGapSec),
      opening: first.side === 'enemy' ? (first.you ? 'you-killed' : 'ally-killed') : first.you ? 'you-died' : 'ally-died',
    };
  });
  return { fights, downs: groups };
}

export function buildReport(e: ImpactEvidence): ImpactReport {
  const reasons: ImpactReason[] = [];
  const suggestions: Array<Suggestion & { weight: number }> = [];
  const { fights, downs } = segmentFights(e);
  // "First" only means something when the clip shows what came before it.
  const earlyFeed = e.feed.some((x) => x.beforeClip);
  const startSeen = (f: Fight) => f.start >= RULES.edgeSec && !(earlyFeed && f.start < RULES.fightGapSec);
  const fightOf = (t: number) => fights.findIndex((f) => t >= f.start - 0.01 && t <= f.end + 0.01);

  // Your finals. A final should also show as a kill-feed row with your light plate; when the feed was
  // readable and no such row is near, the KO probably was an assist the HUD showed in your KO list.
  const sure = new Set(confirmedFinals(e));
  const confirmed = (t: number) => sure.has(t);
  for (const t of e.finals) {
    if (!confirmed(t)) {
      reasons.push({ kind: 'plus', t, rule: 'ko-unconfirmed', points: RULES.assist, heuristic: true, text: `KO at ${fmt(t)}: the kill feed didn’t show it as your final, so it counts like an assist.` });
      continue;
    }
    const fi = fightOf(t);
    const f = fights[fi];
    const before = fi >= 0 ? downs[fi].filter((d) => d.t < t) : [];
    const enemyBefore = before.filter((d) => d.side === 'enemy').length;
    const allyBefore = before.filter((d) => d.side === 'ally').length;
    if (f && before.length === 0 && f.enemyDeaths + f.allyDeaths >= 2 && startSeen(f)) {
      reasons.push({ kind: 'plus', t, rule: 'opening-pick', points: RULES.final + RULES.openingPick, text: `Opening pick at ${fmt(t)}: your final was the fight’s first elimination.` });
    } else if (enemyBefore >= RULES.cleanupAfter && enemyBefore > allyBefore) {
      reasons.push({ kind: 'plus', t, rule: 'cleanup', points: RULES.cleanupFinal, text: `Final at ${fmt(t)} came after the enemy had already lost ${enemyBefore} — cleanup, still useful.`, heuristic: true });
    } else {
      reasons.push({ kind: 'plus', t, rule: 'final', points: RULES.final, text: `Final at ${fmt(t)}.` });
    }
  }
  for (const t of e.assists) reasons.push({ kind: 'plus', t, rule: 'assist', points: RULES.assist, text: `Assist at ${fmt(t)}.` });

  // Your deaths.
  for (const t of e.deaths) {
    const fi = fightOf(t);
    const f = fights[fi];
    const traded = e.finals.some((k) => Math.abs(k - t) <= RULES.tradeSec);
    const opening = f && downs[fi][0].t === t && downs[fi][0].you && f.enemyDeaths + f.allyDeaths >= 2 && startSeen(f);
    if (opening && f.result !== 'won') {
      reasons.push({ kind: 'minus', t, rule: 'opening-death', points: RULES.death + RULES.openingDeath, heuristic: f.result === 'unclear' || f.truncated,
        text: `You were the first one down at ${fmt(t)}${f.result === 'lost' ? ' and your team lost that fight (estimated from the kill feed)' : ''}.` });
      suggestions.push({ t, weight: 5, rule: 'opening-death', text: `You were the first one down at ${fmt(t)}. Before the fight starts, hold cover or stay near your team so the first engage isn’t on you.` });
    } else {
      reasons.push({ kind: 'minus', t, rule: 'death', points: RULES.death, text: `Died at ${fmt(t)}.` });
      if (!traded) suggestions.push({ t, weight: 2, rule: 'untraded-death', text: `You died at ${fmt(t)} without getting a final around it. If you’re being focused, fall back toward your support a second earlier.` });
    }
    if (traded) reasons.push({ kind: 'plus', t, rule: 'traded', points: RULES.traded, text: `You traded: a final within ${RULES.tradeSec}s of your death at ${fmt(t)}.` });

    // Died with the ultimate ready? Charge survives death, so what the icon shows afterwards decides.
    const before = ultStateAt(e.ult.spans, Math.max(0, t - 0.6));
    const midUlt = e.ult.uses.some((u) => u.startSeen && u.start <= t && t <= u.end + 0.5);
    if (before === 'lit' && !midUlt) {
      const after = nextKnownState(e.ult.spans, t + 0.5);
      if (after === 'lit') {
        reasons.push({ kind: 'minus', t, rule: 'died-with-ult', points: RULES.diedWithUlt, text: `You died at ${fmt(t)} with your ultimate ready and unused.` });
        suggestions.push({ t, weight: 6, rule: 'died-with-ult', text: `You died at ${fmt(t)} with your ultimate ready. Use it a moment earlier while you still can, or back off to keep it for the next fight.` });
      } else if (after === undefined) {
        reasons.push({ kind: 'minus', t, rule: 'died-with-ult-probable', points: RULES.diedWithUltProbable, heuristic: true, text: `Your ultimate looked ready when you died at ${fmt(t)} (the clip ends before it shows again, so it may already have been active).` });
        suggestions.push({ t, weight: 3, rule: 'died-with-ult', text: `Your ultimate looked ready when you died at ${fmt(t)}. If it was, using it a beat earlier would have kept its value.` });
      }
    }
  }

  // Ultimate uses.
  const enemyDowns = downs.flat().filter((d) => d.side === 'enemy');
  for (const u of e.ult.uses) {
    const from = u.startSeen ? u.start - 0.5 : u.end - RULES.ultAssumedSec;
    const to = u.end + 2;
    const yours = e.finals.filter((t) => t >= from && t <= to).length + e.assists.filter((t) => t >= from && t <= to).length;
    const team = enemyDowns.filter((d) => d.t >= from && d.t <= to).length;
    const when = u.startSeen ? `from ${fmt(u.start)} to ${fmt(u.end)}` : `ending at ${fmt(u.end)}`;
    const heuristic = !u.startSeen || u.throughDeath;
    if (yours >= 2) reasons.push({ kind: 'plus', t: u.start, rule: 'ult-value', points: RULES.ultValue, heuristic, text: `Your ultimate (${when}) was followed by ${yours} of your finals/assists.` });
    else if (yours >= 1 || team >= 2) reasons.push({ kind: 'plus', t: u.start, rule: 'ult-team-value', points: RULES.ultTeamValue, heuristic, text: `Your ultimate (${when}) lined up with ${team} enemy elimination${team === 1 ? '' : 's'} by your team.` });
    else {
      reasons.push({ kind: 'minus', t: u.start, rule: 'ult-no-value', points: RULES.ultNoValue, heuristic: true, text: `Your ultimate (${when}) had no enemy eliminations around it — possibly wasted, though zoning or saving a teammate doesn’t show in the feed.` });
      suggestions.push({ t: u.start, weight: 4, rule: 'ult-no-value', text: `Your ultimate ${when} didn’t line up with any eliminations. Try pairing it with a teammate’s ultimate, or wait until enemies group up or burn their escapes.` });
    }
    if (u.throughDeath) reasons.push({ kind: 'info', t: u.end, rule: 'ult-through-death', heuristic: true, text: `Your ultimate was used around a death; its exact timing is uncertain.` });
  }

  // Fight-level context.
  for (const f of fights) {
    const contributed = f.yourFinals + f.yourAssists > 0;
    const range = `${fmt(f.start)}–${fmt(f.end)}`;
    if (f.result === 'won' && contributed) reasons.push({ kind: 'plus', t: f.start, rule: 'won-fight', points: RULES.wonFightContributed, heuristic: true, text: `Your team came out ahead in the fight at ${range} (${f.enemyDeaths} enemy vs ${f.allyDeaths} ally eliminations in the feed), with your involvement.` });
    else if (f.result !== 'unclear') reasons.push({ kind: 'info', t: f.start, rule: 'fight-result', heuristic: true, text: `Fight at ${range}: ${f.enemyDeaths} enemy vs ${f.allyDeaths} ally eliminations seen — ${f.result === 'even' ? 'roughly even' : f.result}${f.truncated ? ' (partly outside the clip)' : ''}.` });
    // Ultimate held through a lost fight while alive.
    if (f.result === 'lost' && f.yourDeaths === 0) {
      const lit = e.ult.spans.some((s) => s.state === 'lit' && s.start <= f.start && s.end >= f.end);
      if (lit && !e.ult.uses.some((u) => u.end >= f.start && u.start <= f.end)) {
        suggestions.push({ t: f.start, weight: 5, rule: 'ult-held-lost-fight', text: `Your ultimate stayed ready through the fight your team lost at ${range}. Even a defensive or zoning ultimate might have changed it.` });
      }
    }
    if (f.opening === 'you-killed' && f.enemyDeaths + f.allyDeaths >= 2 && startSeen(f)) {
      suggestions.push({ t: f.start, weight: 1, rule: 'keep-opening-picks', text: `Opening pick at ${fmt(f.start)} — keep looking for that angle; fights that start with the enemy a player down usually go your way.` });
    }
  }
  const cleanupOnly = reasons.some((r) => r.rule === 'cleanup') && reasons.filter((r) => r.rule === 'final' || r.rule === 'opening-pick').length === 0;
  if (cleanupOnly) suggestions.push({ t: e.finals[0], weight: 2, rule: 'cleanup-only', text: 'Your finals came after the fight was already decided. Look to get involved earlier, when one pick swings the fight.' });

  const points = Math.round(reasons.reduce((s, r) => s + (r.points ?? 0), 0) * 10) / 10;
  const anything = e.finals.length + e.assists.length + e.deaths.length + e.ult.uses.length > 0;
  const band: ImpactBand = !anything ? 'not-enough-evidence'
    : points >= 9 ? 'decisive' : points >= 5 ? 'strong' : points >= 2 ? 'helpful' : points > -2 ? 'neutral' : points > -5 ? 'costly' : 'very-costly';

  const unknowns = [
    'Alive counts aren’t shown in this HUD, so fight results are estimated from kill-feed counts.',
    'Heroes of eliminated players and the Tab/end scoreboard are not read in this version.',
  ];
  if (fights.some((f) => f.truncated)) unknowns.push('Part of a fight happened outside this clip.');
  if (e.ult.seenFraction < 0.5) unknowns.push('Your ultimate icon was not readable for most of the clip, so ultimate use may be missed.');
  if (!e.feed.length && e.finals.length + e.deaths.length > 0) unknowns.push('No teammate or enemy kill-feed rows were read, so the rest of the fight is unknown.');
  if (e.textReading !== 'on') unknowns.push('Text reading was off; only your saved clip events and HUD shapes were used.');
  unknowns.push(...e.notes);

  const unconfirmed = reasons.filter((r) => r.rule === 'ko-unconfirmed').length;
  let c = 0.9;
  if (e.textReading !== 'on') c -= 0.15;
  if (e.ult.seenFraction < 0.5) c -= 0.2;
  if (!fights.length || fights.every((f) => f.truncated)) c -= 0.15;
  if (!fights.length || fights.every((f) => f.result === 'unclear')) c -= 0.15;
  if (!e.feed.length) c -= 0.2;
  if (unconfirmed * 2 > e.finals.length && unconfirmed) c -= 0.15;
  c -= 0.25 * e.notes.length;
  if (reasons.some((r) => r.heuristic && Math.abs(r.points ?? 0) >= 2)) c -= 0.1;
  const order: Confidence[] = ['low', 'medium', 'high'];
  const raw: Confidence = c >= 0.75 ? 'high' : c >= 0.5 ? 'medium' : 'low';
  const confidence = order[Math.min(order.indexOf(raw), order.indexOf(RULES.maxConfidence))];

  const fightText = fights.length
    ? `${fights.length} fight${fights.length === 1 ? '' : 's'} (${fights.map((f) => f.result === 'unclear' ? 'result unclear' : f.result).join(', ')})`
    : 'no fight seen';
  const finals = sure.size;
  const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
  const headline = band === 'not-enough-evidence'
    ? 'Nothing in this clip shows your effect on a fight yet.'
    : `${bandLabel(band)}: ${plural(finals, 'final')}${unconfirmed ? `, ${plural(unconfirmed, 'unconfirmed KO')}` : ''}, ${plural(e.assists.length, 'assist')}, ${plural(e.deaths.length, 'death')}; ${fightText}.`;

  return {
    band,
    confidence,
    headline,
    fights,
    reasons: reasons.sort((a, b) => (a.t ?? 0) - (b.t ?? 0)),
    suggestions: suggestions.sort((a, b) => b.weight - a.weight).slice(0, 4).map(({ weight: _w, ...s }) => s).sort((a, b) => (a.t ?? 0) - (b.t ?? 0)),
    unknowns,
    points,
    confirmedFinals: [...sure],
  };
}
