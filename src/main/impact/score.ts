// Impact v2: one 0-100 estimate per clip, split into parts that add up to it, plus a short coach's read and
// the ultimate section. Everything comes from what is visible in the clip (kill feed, KO list, death screen, the
// ultimate icon). Nothing here sees abilities, positioning, healing or fight outcomes, and the UI says so.
import type { CoachNote, ImpactEvidence, ImpactPart, ImpactReport, ImpactV2, UltReport, UltUseReport } from '../../shared/impact';

/** Seconds after an ultimate in which your team's KOs count as following it. */
export const ULT_WINDOW_SEC = 6;
const TRADE_SEC = 3;
/** Seconds of death screen after a death (a respawn takes about ten). */
const DEAD_SEC = 10;
/** Ready this long without being used is worth saying. */
const HELD_NOTE_SEC = 12;

const FINAL_POINTS = 12, FINALS_MAX = 40;
const ASSIST_POINTS = 3, FIGHT_MAX = 15;
const ULT_PAID = 10, ULT_SOME = 5, ULT_DIED_READY = 8, ULT_HELD = 4, ULT_MAX = 15;
const SURVIVAL_MAX = 25, DEATH_COST = 8, TRADE_BONUS = 3;

const fmt = (t: number) => `${t.toFixed(1)}s`;
const plural = (n: number, one: string, many = one + 's') => `${n} ${n === 1 ? one : many}`;
const round1 = (n: number) => Math.round(n * 10) / 10;

export function ultReport(e: ImpactEvidence): UltReport {
  const dead = e.deaths.map((t) => ({ start: t, end: Math.min(e.durationSec, t + DEAD_SEC) }));
  const allyKos = e.feed.filter((f) => !f.beforeClip && f.scorer === 'ally').map((f) => f.t);
  const uses: UltUseReport[] = e.ult.uses.map((u) => {
    const t = u.startSeen && !u.throughGap ? u.start : u.end;
    const teamKos = [...e.finals, ...e.assists, ...allyKos].filter((x) => x >= t && x <= t + ULT_WINDOW_SEC).length;
    return { t, teamKos, windowSec: ULT_WINDOW_SEC, verdict: u.throughGap ? 'unclear' : teamKos >= 2 ? 'paid-off' : teamKos === 1 ? 'some' : 'none' };
  });
  const lit = e.ult.spans.filter((s) => s.state === 'lit');
  const readySec = round1(lit.reduce((n, s) => n + (s.end - s.start), 0));
  // A ready stretch that ended by the clip ending, a death or the HUD going away (not by a use) was held.
  const usedEnds = e.ult.uses.map((u) => u.end);
  const heldSec = round1(Math.max(0, ...lit.filter((s) => !usedEnds.some((x) => Math.abs(x - s.end) <= 1.5)).map((s) => s.end - s.start)));
  const diedReady = e.deaths.filter((t) => lit.some((s) => s.start <= t - 0.3 && s.end >= t - 1.5) && !uses.some((u) => u.t <= t && t - u.t < 1));
  return { spans: e.ult.spans, dead, uses, readySec, heldSec, diedReady, seen: e.ult.seenFraction };
}

export function buildV2(e: ImpactEvidence, base: Pick<ImpactReport, 'fights'>): ImpactV2 {
  const ultimate = ultReport(e);
  const f = e.finals.length, a = e.assists.length, d = e.deaths.length;
  const trades = e.deaths.filter((t) => e.finals.some((k) => Math.abs(k - t) <= TRADE_SEC)).length;

  const finals = Math.min(FINALS_MAX, f * FINAL_POINTS);
  const fight = Math.min(FIGHT_MAX, a * ASSIST_POINTS);
  const paid = ultimate.uses.filter((u) => u.verdict === 'paid-off').length;
  const some = ultimate.uses.filter((u) => u.verdict === 'some').length;
  const heldPenalty = ultimate.heldSec >= HELD_NOTE_SEC && !ultimate.diedReady.length ? ULT_HELD : 0;
  const ults = Math.max(0, Math.min(ULT_MAX, paid * ULT_PAID + some * ULT_SOME - ultimate.diedReady.length * ULT_DIED_READY - heldPenalty));
  const survival = Math.max(0, Math.min(SURVIVAL_MAX, SURVIVAL_MAX - d * DEATH_COST + trades * TRADE_BONUS));

  const parts: ImpactPart[] = [
    { id: 'finals', label: 'Finals', points: finals, max: FINALS_MAX,
      detail: f ? `${plural(f, 'Final')} confirmed by a kill-feed row of yours (${FINAL_POINTS} each, up to ${FINALS_MAX}).` : 'No Final confirmed by a kill-feed row of yours.' },
    { id: 'fight', label: 'Fight contribution', points: fight, max: FIGHT_MAX,
      detail: a ? `${plural(a, 'assist')} (KOs you took part in, ${ASSIST_POINTS} each, up to ${FIGHT_MAX}). Damage, healing and space created are not measured.` : 'No assists detected. Damage, healing and space created are not measured.' },
    { id: 'ultimates', label: 'Ultimates', points: ults, max: ULT_MAX,
      detail: ultDetail(ultimate, paid, some) },
    { id: 'survival', label: 'Survival', points: survival, max: SURVIVAL_MAX,
      detail: d ? `${plural(d, 'death')} (−${DEATH_COST} each)${trades ? `, ${plural(trades, 'trade')} (+${TRADE_BONUS} each: a Final within ${TRADE_SEC}s of the death)` : ''}.` : 'No deaths in this clip.' },
  ];
  const score = Math.round(parts.reduce((n, p) => n + p.points, 0));
  const supported = f + a + d;

  return {
    score: supported ? score : 0,
    parts: supported ? parts : parts.map((p) => ({ ...p, points: 0 })),
    verdict: verdict(score, f, a, d, supported, ultimate),
    estimate: true,
    coach: supported || ultimate.uses.length ? coach(e, base, ultimate, trades) : [],
    ultimate,
    notObservable: [
      'Abilities and cooldowns are not read from the screen, so there is no abilities score.',
      'Positioning is not measured: only when you died, never where.',
      'Damage, healing and objective time are not on screen during play. The Tab scoreboard is not read in this version.',
    ],
  };
}

function ultDetail(u: UltReport, paid: number, some: number): string {
  if (!u.uses.length && !u.diedReady.length && u.heldSec < HELD_NOTE_SEC) return u.seen < 0.5 ? 'The ultimate icon was unclear for most of the clip.' : 'No ultimate use seen.';
  const bits: string[] = [];
  if (u.uses.length) bits.push(`${plural(u.uses.length, 'use')}${paid ? `, ${paid} followed by 2+ team KOs (+${ULT_PAID} each)` : ''}${some ? `, ${some} by one (+${ULT_SOME})` : ''}`);
  if (u.diedReady.length) bits.push(`died with it ready ${u.diedReady.length}× (−${ULT_DIED_READY} each)`);
  else if (u.heldSec >= HELD_NOTE_SEC) bits.push(`ready for ${u.heldSec.toFixed(0)}s without use (−${ULT_HELD})`);
  return bits.join('; ') + '.';
}

function verdict(score: number, f: number, a: number, d: number, supported: number, u: UltReport): string {
  if (!supported) return 'Not enough on screen to rate this clip. No Final, assist or death was detected.';
  const lead = score >= 65 ? 'Big clip' : score >= 45 ? 'Solid clip' : score >= 25 ? 'Quiet clip' : 'Rough clip';
  const got = [f ? plural(f, 'Final') : '', a ? plural(a, 'assist') : ''].filter(Boolean).join(' and ');
  const life = d ? `${plural(d, 'death')}${u.diedReady.length ? ', one with the ultimate ready' : ''}` : 'no deaths';
  return `${lead}: ${got || 'no Finals or assists'}, ${life}.`;
}

/** 1 to 3 notes, most useful first, then in time order. */
function coach(e: ImpactEvidence, base: Pick<ImpactReport, 'fights'>, u: UltReport, trades: number): CoachNote[] {
  const notes: Array<CoachNote & { rank: number }> = [];
  for (const use of u.uses) {
    if (use.verdict === 'paid-off') notes.push({ t: use.t, tone: 'good', rank: 9, text: `Ult at ${fmt(use.t)} → ${plural(use.teamKos, 'team KO')} in ${use.windowSec}s: paid off.` });
    else if (use.verdict === 'some') notes.push({ t: use.t, tone: 'neutral', rank: 5, text: `Ult at ${fmt(use.t)} → 1 team KO in ${use.windowSec}s. Some payoff; it may have created space this screen can't show.` });
    else if (use.verdict === 'none') notes.push({ t: use.t, tone: 'bad', rank: 7, text: `Ult at ${fmt(use.t)} → no team KO in the next ${use.windowSec}s.` });
  }
  for (const t of u.diedReady) notes.push({ t, tone: 'bad', rank: 10, text: `Died with the ultimate ready (${fmt(t)}). Using it first may have changed that exchange.` });
  if (u.heldSec >= HELD_NOTE_SEC && !u.diedReady.length) {
    const span = u.spans.filter((s) => s.state === 'lit').sort((x, y) => (y.end - y.start) - (x.end - x.start))[0];
    if (span) notes.push({ t: span.start, tone: 'neutral', rank: 4, text: `Ultimate was ready for ${u.heldSec.toFixed(0)}s without being used.` });
  }
  for (const fight of base.fights) {
    if (fight.opening === 'you-died') notes.push({ t: fight.start, tone: 'bad', rank: 8, text: `First down in this exchange (${fmt(fight.start)}). Check whether you went in ahead of your team.` });
    if (fight.opening === 'you-killed') notes.push({ t: fight.start, tone: 'good', rank: 6, text: `Your Final opened this exchange (${fmt(fight.start)}).` });
  }
  if (e.deaths.length) {
    const t = e.deaths[0];
    notes.push({ t, tone: 'bad', rank: 2, text: `Down at ${fmt(t)}${e.finals.some((k) => k < t) ? ` after ${plural(e.finals.filter((k) => k < t).length, 'Final')}` : ''}. Pause just before it: was there cover, and could a support still see you?` });
  }
  if (trades) {
    const t = e.deaths.find((x) => e.finals.some((k) => Math.abs(k - x) <= TRADE_SEC))!;
    notes.push({ t, tone: 'neutral', rank: 3, text: `Traded at ${fmt(t)}: a Final landed within ${TRADE_SEC}s of your death.` });
  }
  if (e.finals.length >= 2) {
    const quick = e.finals.slice(1).findIndex((t, i) => t - e.finals[i] <= 4);
    if (quick >= 0) notes.push({ t: e.finals[quick], tone: 'good', rank: 6, text: `Two Finals ${fmt(e.finals[quick + 1] - e.finals[quick])} apart from ${fmt(e.finals[quick])}.` });
  }
  const seen = new Set<string>();
  return notes.sort((a, b) => b.rank - a.rank || a.t - b.t).filter((n) => !seen.has(n.text) && seen.add(n.text)).slice(0, 3)
    .sort((a, b) => a.t - b.t).map(({ rank: _rank, ...n }) => n);
}
