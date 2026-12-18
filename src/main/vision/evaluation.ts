import { score, type DetectedEvent } from './harness';
import { StreakTracker, type StreakConfig } from '../streak';

/** All times are seconds from the first frame of the source video. Empty arrays mean reviewed negatives. */
export interface EvaluationLabels {
  schemaVersion: 1;
  finalHits: number[];
  assists: number[];
  deaths: number[];
  ownHero: Array<{ start: number; end: number; hero: string }>;
  killFeed: Array<{ t: number; attacker: string; victim: string; attackerHero?: string; victimHero?: string }>;
  boundaries: Array<{ start: number; end: number }>;
  streakConfig: StreakConfig;
}

/** Replays the production streak policy; this measures policy boundaries, not encoder seek accuracy. */
export function clipBoundaries(events: DetectedEvent[], config: StreakConfig) {
  const tracker = new StreakTracker(config);
  const clips: Array<{ start: number; end: number }> = [];
  let start = 0;
  const close = () => { if (tracker.isActive) clips.push({ start: Math.max(0, start), end: tracker.currentEndAt / 1000 }); tracker.finish(); };
  for (const e of events.filter(e => ['kill', 'death', 'match_end'].includes(e.type)).sort((a,b) => a.t-b.t)) {
    const t = e.t * 1000;
    if (tracker.isActive && t > tracker.currentStopAt) close();
    if (e.type === 'kill') {
      let action = tracker.onKill(t);
      if (action.type === 'restart') { close(); action = tracker.onKill(t); }
      if (action.type === 'start') start = (t-action.pastDurationMs)/1000;
    } else if (e.type === 'death') tracker.cut(t);
    else close();
  }
  close();
  return clips;
}

export function evaluate(events: DetectedEvent[], labels: EvaluationLabels, toleranceSec = 1.5) {
  const times = (type: string) => events.filter(e => e.type === type).map(e => e.t);
  const finals = events.filter(e => e.type === 'kill' && e.finalHit);
  const heroEvents = events.filter(e => e.type === 'info:local_hero').sort((a,b)=>a.t-b.t);
  let correct = 0, total = 0, unknown = 0;
  // Fixed 100 ms samples include startup and stale predictions after hero switches.
  for (const span of labels.ownHero) for (let t = span.start; t < span.end; t += .1) {
    const prediction = heroEvents.filter(e=>e.t<=t).at(-1)?.value;
    total++; if (!prediction) unknown++;
    if (String(prediction).toLowerCase() === span.hero.toLowerCase()) correct++;
  }
  const predicted = clipBoundaries(events, labels.streakConfig);
  const used = new Set<number>();
  const errors = labels.boundaries.map(truth => {
    let best = -1, distance = Infinity;
    predicted.forEach((p,i)=> { const d = Math.abs(p.start-truth.start)+Math.abs(p.end-truth.end); if (!used.has(i) && p.end >= truth.start && p.start <= truth.end && d < distance) { best=i; distance=d; } });
    if (best < 0) return null;
    used.add(best);
    return { startErrorMs: Math.round((predicted[best].start-truth.start)*1000), endErrorMs: Math.round((predicted[best].end-truth.end)*1000) };
  });
  const feed = events.filter(e=>e.type==='kill_feed');
  const feedUsed = new Set<number>();
  let feedTp = 0;
  for (const truth of labels.killFeed) {
    const i = feed.findIndex((e,i)=> { const v=e.value as Record<string,unknown>; return !feedUsed.has(i) && Math.abs(e.t-truth.t)<=toleranceSec && v?.attacker===truth.attacker && v?.victim===truth.victim && (!truth.attackerHero || v.attacker_character_name===truth.attackerHero) && (!truth.victimHero || v.victim_character_name===truth.victimHero); });
    if(i>=0) {feedUsed.add(i);feedTp++;}
  }
  return {
    finalHits: score(finals.map(e=>e.t),labels.finalHits,toleranceSec),
    assists: score(times('assist'),labels.assists,toleranceSec), deaths: score(times('death'),labels.deaths,toleranceSec),
    finalHitEmissionLatencyMs: finals.map(e=>Math.round(((e.emittedAt ?? e.t)-e.t)*1000)),
    hero: { correct, total, unknown, accuracy: total ? correct/total : null },
    killFeed: { truePositives: feedTp, falsePositives: feed.length-feedTp, missed: labels.killFeed.length-feedTp },
    boundaries: { predicted, errors, missed: errors.filter(e=>e===null).length, extra: predicted.length-used.size },
  };
}
