// One place that turns raw screen-read data (hero text, victim names, repeated kill reports) into clean
// values. Used when a clip is written and, because older sidecars hold the raw reads, again when one
// is read back ("migrate on read"). Pure functions, unit-tested with synthetic reads.

import type { ClipEvent, ClipSidecar } from '../shared/types';
import { canonicalHero, exactHero, heroOf } from './studio/clip-rules';
import { isVerifiedFinalHit } from './highlight-rule';
import { isRuleTag, scoreClip } from './scoring';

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

function hasCounter(e: ClipEvent): boolean {
  return Number.isSafeInteger(e.total) && e.total! > 0;
}

function sameKill(a: ClipEvent, b: ClipEvent, sameTimestamp: boolean): boolean {
  if (isVerifiedFinalHit(a.finalHit) && isVerifiedFinalHit(b.finalHit)) return a.finalHit.rowId === b.finalHit.rowId;
  if (hasCounter(a) && hasCounter(b) && a.total !== b.total) return false;
  const gap = Math.abs(a.at - b.at);
  const x = a.victim ?? a.finalHit?.victim;
  const y = b.victim ?? b.finalHit?.victim;
  if (x && y) return gap < SAME_VICTIM_RESPAWN_MS && nameSimilarity(x, y) >= 0.8;
  return sameTimestamp && !x && !y && gap < SAME_FRAME_MS;
}

/** Resolve stronger evidence first so an earlier fuzzy match cannot swallow a row or a counter. */
export function dedupeKills(events: ClipEvent[], sameTimestamp = true): ClipEvent[] {
  const strength = (e: ClipEvent) => isVerifiedFinalHit(e.finalHit) ? 2 : hasCounter(e) ? 1 : 0;
  const ordered = [...events].sort((a, b) => a.at - b.at);
  const kills = ordered.map((event, index) => ({ event, index })).filter(k => k.event.type === 'kill');
  const kept: ClipEvent[] = [];
  const duplicates = new Set<number>();
  for (const { event, index } of kills.sort((a, b) => strength(b.event) - strength(a.event))) {
    if (kept.some(k => sameKill(k, event, sameTimestamp))) duplicates.add(index);
    else kept.push(event);
  }
  return ordered.filter((_, index) => !duplicates.has(index));
}

/** Cleans one event's hero/victim fields. Returns the same object when nothing changed. */
function cleanEvent(e: ClipEvent): ClipEvent {
  const victim = e.victim === undefined ? undefined : cleanVictimName(e.victim);
  const myHero = exactHero(e.myHero);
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
export function cleanClipData<T extends Pick<ClipSidecar, 'events' | 'hero' | 'heroGuess'>>(clip: T, fresh = false): T {
  // Same-timestamp victim-less repeats are only merged for a clip being written now: stored evidence
  // is not rewritten on read, and hand-made or recovered sidecars may stack events on one timestamp.
  const events = dedupeKills((clip.events ?? []).map(cleanEvent), fresh);
  // Only exact reads can enter heroOf, Studio filters and hero tags. Keep a noisy
  // display suggestion separate, including when a migrated clip is read again.
  const hero = heroOf({ hero: clip.hero, events });
  const out = { ...clip, events } as T;
  // Denormalised counts for anything that reads the sidecar JSON without replaying the events (Finals only
  // ever come from a confirmed `you -> victim` kill-feed row; assists are everything else you took part in).
  (out as Pick<ClipSidecar, 'finals' | 'assists'>).finals = events.filter((e) => e.type === 'kill').length;
  (out as Pick<ClipSidecar, 'finals' | 'assists'>).assists = events.filter((e) => e.type === 'assist').length;
  if (hero) out.hero = hero;
  else delete out.hero;
  const guess = !hero && !events.some(e => e.myHero) && normalizeHero(clip.hero ?? clip.heroGuess);
  if (guess) out.heroGuess = guess;
  else delete out.heroGuess;
  return out;
}

/** Rebuild rule tags together with the score, keeping unrelated sidecar tags. */
export function rescoreSidecar(c: ClipSidecar, previous: ClipSidecar): ClipSidecar {
  const { score, tags, breakdown } = scoreClip(c);
  const extra = (c.tags ?? []).filter(tag => !isRuleTag(tag) && !previous.ai?.tags?.includes(tag));
  return { ...c, score, scoreBreakdown: breakdown, tags: [...new Set([...tags, ...extra])] };
}

export function migrateSidecar(c: ClipSidecar): ClipSidecar {
  const cleaned = cleanClipData(c);
  if (cleaned.events.length !== (c.events ?? []).length) return rescoreSidecar(cleaned, c);
  const at = (c.tags ?? []).findIndex(t => t.startsWith('hero:'));
  const tags = (c.tags ?? []).filter(t => !t.startsWith('hero:'));
  if (cleaned.hero && at >= 0) tags.splice(at, 0, `hero:${cleaned.hero}`);
  return { ...cleaned, tags };
}
