// One place that turns raw screen-read data (hero text, victim names, repeated kill reports) into clean
// values. Used when a clip is written and, because older sidecars hold the raw reads, again when one
// is read back ("migrate on read"). Pure functions, unit-tested with synthetic reads.

import type { ClipEvent, ClipSidecar } from '../shared/types';
import { canonicalHero, exactHero } from './studio/clip-rules';

/**
 * The one hero id used everywhere: the roster's display name ("Deadpool", "Magik", "Cloak & Dagger").
 * Reads like "DEADPOOL", "deadpool", "IE NM  ND DEADPOOL" or "DEADPQOOL" all land on the same value.
 * Anything that is not a hero (or not recognisable) is undefined.
 */
export function normalizeHero(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  return exactHero(raw) ?? canonicalHero(raw);
}

const DIFFICULTIES = ['Easy', 'Normal', 'Hard', 'Expert', 'Advanced', 'Beginner'];

function editDistance(a: string, b: string): number {
  const d = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = d[0];
    d[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cur = d[j];
      d[j] = Math.min(d[j] + 1, d[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = cur;
    }
  }
  return d[b.length];
}

/**
 * Victim names read off the kill feed. Bots are "HERO-Difficulty" ("DEADPOOL-Easy"), and the reader adds
 * noise around that shape: a stray token in front ("ilk DEADPQOOL-Easy"), a misread difficulty or junk
 * after it ("DEADPOOL-Exsy HREM!"), a letter or two wrong in the hero. For a bot-shaped name the hero is
 * matched against the roster and the difficulty against the known list; human names are only trimmed,
 * because their spelling is not ours to correct.
 */
export function cleanVictimName(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const text = raw.replace(/\s+/g, ' ').trim();
  if (!text) return undefined;
  const dash = text.match(/^(.*?)\s?[-–]\s?([A-Za-z]{3,9})\b(.*)$/);
  if (dash) {
    const word = dash[2].toLowerCase();
    const diff = DIFFICULTIES.find((d) => editDistance(word, d.toLowerCase()) <= (d.length >= 5 ? 2 : 1));
    // The hero is the tail of what precedes the dash: junk tokens sit in front of it.
    const hero = diff ? normalizeHero(dash[1]) : undefined;
    if (diff && hero) return `${hero.toUpperCase()}-${diff}`;
  }
  return text.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}._]+$/gu, '').trim() || undefined;
}

/** 0..1 likeness of two names, forgiving the letters the feed's font confuses (same folding as the live detector). */
function nameSimilarity(a: string, b: string): number {
  const fold = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/[IL1|]/g, 'I').replace(/[O0Q]/g, 'O').replace(/5/g, 'S').replace(/8/g, 'B');
  const x = fold(a);
  const y = fold(b);
  if (!x || !y) return 0;
  return 1 - editDistance(x, y) / Math.max(x.length, y.length);
}

/** How long the same player cannot plausibly be KO'd twice (the respawn timer), in ms. */
export const SAME_VICTIM_RESPAWN_MS = 8000;
/** Two victim-less kill reports with the same timestamp are one KO read twice. */
export const SAME_FRAME_MS = 1;

/**
 * Drops repeated reports of one KO: the same victim again inside the respawn time, or two victim-less
 * reports in the same instant. Order is kept; the first report wins. Deaths and assists are untouched.
 */
export function dedupeKills(events: ClipEvent[], sameTimestamp = true): ClipEvent[] {
  const kept: ClipEvent[] = [];
  for (const e of [...events].sort((a, b) => a.at - b.at)) {
    if (e.type !== 'kill') {
      kept.push(e);
      continue;
    }
    const dup = kept.some((k) => {
      if (k.type !== 'kill') return false;
      const gap = Math.abs(e.at - k.at);
      if (e.victim && k.victim) return gap < SAME_VICTIM_RESPAWN_MS && nameSimilarity(e.victim, k.victim) >= 0.8;
      return sameTimestamp && !e.victim && !k.victim && gap < SAME_FRAME_MS;
    });
    if (!dup) kept.push(e);
  }
  return kept;
}

/** Cleans one event's hero/victim fields. Returns the same object when nothing changed. */
function cleanEvent(e: ClipEvent): ClipEvent {
  const victim = e.victim === undefined ? undefined : cleanVictimName(e.victim);
  const myHero = e.myHero === undefined ? undefined : normalizeHero(e.myHero);
  const victimHero = e.victimHero === undefined ? undefined : normalizeHero(e.victimHero);
  if (victim === e.victim && myHero === e.myHero && victimHero === e.victimHero) return e;
  const out: ClipEvent = { ...e };
  for (const [k, v] of [['victim', victim], ['myHero', myHero], ['victimHero', victimHero]] as const) {
    if (v === undefined) delete out[k];
    else out[k] = v;
  }
  return out;
}

/** Hero, victim names and duplicate kills of a clip, in their canonical form. */
export function cleanClipData<T extends Pick<ClipSidecar, 'events' | 'hero'>>(clip: T, fresh = false): T {
  // Same-timestamp victim-less repeats are only merged for a clip being written now: stored evidence
  // is not rewritten on read, and hand-made or recovered sidecars may stack events on one timestamp.
  const events = dedupeKills((clip.events ?? []).map(cleanEvent), fresh);
  // The hero field is the clip's own read; fall back to the hero its events agree on.
  let hero = normalizeHero(clip.hero);
  if (!hero) {
    const votes = new Map<string, number>();
    for (const e of events) if (e.myHero) votes.set(e.myHero, (votes.get(e.myHero) ?? 0) + 1);
    const [top, next] = [...votes.entries()].sort((a, b) => b[1] - a[1]);
    if (top && (!next || top[1] > next[1])) hero = top[0];
  }
  const out = { ...clip, events } as T;
  if (hero) out.hero = hero;
  else delete out.hero;
  return out;
}

/** Old sidecars carry "hero:DEADPOOL" style tags and "3k"-style counts from before cleaning: rebuild them. */
export function migrateSidecar(c: ClipSidecar): ClipSidecar {
  const cleaned = cleanClipData(c);
  // Replace the hero tag where it stands (so the order is kept); a clip with no hero tag is left alone.
  const own = (c.tags ?? []).filter((t) => !t.startsWith('hero:'));
  const at = (c.tags ?? []).findIndex((t) => t.startsWith('hero:'));
  const tags = (c.tags ?? []).filter((t) => !t.startsWith('hero:'));
  if (cleaned.hero && at >= 0) tags.splice(Math.min(at, own.length), 0, `hero:${cleaned.hero}`);
  return { ...cleaned, tags: fixKillTags(tags, cleaned.events) };
}

function fixKillTags(tags: string[], events: ClipEvent[]): string[] {
  const kills = events.filter((e) => e.type === 'kill').length;
  // Only touch the count tag when dedupe changed it; the multi-kill words follow from the same count.
  const had = tags.find((t) => /^\d+k$/.test(t));
  if (!had || Number(had.slice(0, -1)) === kills) return tags;
  const words: Record<number, string> = { 2: 'double', 3: 'triple', 4: 'quad', 5: 'penta', 6: 'hexa' };
  const drop = new Set(['double', 'triple', 'quad', 'penta', 'hexa', had]);
  const next = tags.filter((t) => !drop.has(t));
  if (kills >= 1) next.push(`${kills}k`);
  if (kills >= 2 && words[Math.min(kills, 6)]) next.push(words[Math.min(kills, 6)]);
  return next;
}
