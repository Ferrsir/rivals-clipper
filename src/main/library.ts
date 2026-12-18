// The clip Library: an index over every clip's JSON sidecar, with search, filters and ranking.
// Sidecars stay the source of truth. The index lives in memory and rescans only files that changed,
// so it stays fast with thousands of clips and needs no native database module.

import fs from 'node:fs';
import path from 'node:path';
import type { ClipSidecar } from '../shared/types';
import { heroOf } from './studio/clip-rules';
import { migrateSidecar } from './clip-clean';
import { readLocalMatch } from '../shared/local-match';
import { readFavoritedAt, readUserDetails } from '../shared/clip-details';

export type ClipSort = 'new' | 'score' | 'kills' | 'rating' | 'favorites';

export interface ClipQuery {
  /** Free text: matched against hero, map, mode, game type, tags, victim heroes and the AI summary. */
  text?: string;
  hero?: string;
  map?: string;
  gameType?: string;
  /** Exact user-provided local reference; never matched against unverified raw matchId. */
  localMatchReference?: string;
  /** Only clips the user marked as favorites. */
  favoritesOnly?: boolean;
  /** Every tag listed must be on the clip. */
  tags?: string[];
  minKills?: number;
  minRating?: number;
  trigger?: 'auto' | 'manual';
  /** Epoch ms bounds on createdAt. */
  since?: number;
  until?: number;
  sort?: ClipSort;
  limit?: number;
  offset?: number;
}

export interface ClipQueryResult {
  items: ClipSidecar[];
  /** Matches before limit/offset. */
  total: number;
}

export interface IndexedClipQueryResult extends ClipQueryResult {
  /** Full index size from the same snapshot as the queried matches. */
  libraryTotal: number;
  /** Filtered matches across all pages, never just the returned items. */
  summary: LibrarySummary;
}

export interface LibrarySummary {
  /** Stored kill detections, not verified final hits or unique events. Null means no detections. */
  hitDetections: number | null;
  /** All tied leaders by number of matching clips with recognized hero metadata. */
  topHeroes: Facet[];
  /** Best saved rule score, excluding user rating and AI hype. Null if no usable evidence. */
  bestRuleScore: number | null;
}

export interface Facet {
  value: string;
  count: number;
}

export interface LibraryFacets {
  heroes: Facet[];
  maps: Facet[];
  gameTypes: Facet[];
  localMatches: Facet[];
  /** Clips the user marked as favorites. */
  favorites: number;
  tags: Facet[];
  total: number;
}

export const killCount = (c: ClipSidecar): number => c.events.filter((e) => e.type === 'kill').length;

const norm = (s: string | undefined) => (s ?? '').trim().toLowerCase();

function haystack(c: ClipSidecar): string {
  const victims = c.events.map((e) => e.victimHero ?? '').join(' ');
  return [c.hero, c.match.map, c.match.gameMode, c.match.gameType, c.endedMatch, victims, c.ai?.summary,
    readLocalMatch(c.localMatch)?.reference, c.userDetails?.title, c.userDetails?.description, ...c.tags].map(norm).join(' ');
}

function filterClips(clips: ClipSidecar[], q: ClipQuery): ClipSidecar[] {
  const words = norm(q.text).split(/\s+/).filter(Boolean);
  const tags = (q.tags ?? []).map(norm).filter(Boolean);
  return clips.filter((c) => {
    if (q.hero && norm(c.hero) !== norm(q.hero)) return false;
    if (q.map && norm(c.match.map) !== norm(q.map)) return false;
    if (q.gameType && norm(c.match.gameType) !== norm(q.gameType)) return false;
    if (typeof q.localMatchReference === 'string' && readLocalMatch(c.localMatch)?.reference !== q.localMatchReference) return false;
    if (q.favoritesOnly === true && readFavoritedAt(c.favoritedAt) === undefined) return false;
    if (q.trigger && c.trigger !== q.trigger) return false;
    if (q.minKills && killCount(c) < q.minKills) return false;
    if (q.minRating && (c.rating ?? 0) < q.minRating) return false;
    if (q.since && c.createdAt < q.since) return false;
    if (q.until && c.createdAt > q.until) return false;
    if (tags.length) {
      const have = new Set(c.tags.map(norm));
      if (!tags.every((t) => have.has(t))) return false;
    }
    if (words.length) {
      const h = haystack(c);
      if (!words.every((w) => h.includes(w))) return false;
    }
    return true;
  });
}

const SORTS: Record<ClipSort, true> = { new: true, score: true, kills: true, rating: true, favorites: true };

function pageClips(matches: ClipSidecar[], q: ClipQuery): ClipQueryResult {
  const sort: ClipSort = q.sort !== undefined && Object.hasOwn(SORTS, q.sort) ? q.sort : 'new';
  const key: Record<ClipSort, (c: ClipSidecar) => number> = {
    new: (c) => c.createdAt,
    score: (c) => c.score,
    kills: (c) => killCount(c),
    rating: (c) => c.rating ?? 0,
    // Favorites first (most recently favorited first), then everything else by the usual tie-breaks.
    favorites: (c) => readFavoritedAt(c.favoritedAt) ?? 0,
  };
  // Ties fall back to score, then newest, so ordering is stable and sensible.
  matches.sort((a, b) => key[sort](b) - key[sort](a) || b.score - a.score || b.createdAt - a.createdAt);
  const offset = Math.max(0, q.offset ?? 0);
  const limit = Math.max(1, q.limit ?? 200);
  return { items: matches.slice(offset, offset + limit), total: matches.length };
}

/** Filter, sort and page a list of clips. Pure, so the UI and the Studio get the same answer. */
export function queryClips(clips: ClipSidecar[], q: ClipQuery = {}): ClipQueryResult {
  return pageClips(filterClips(clips, q), q);
}

function count(values: Array<string | undefined>): Facet[] {
  const m = new Map<string, number>();
  for (const v of values) if (v) m.set(v, (m.get(v) ?? 0) + 1);
  return [...m].map(([value, n]) => ({ value, count: n })).sort((a, b) => b.count - a.count || a.value.localeCompare(b.value));
}

// Legacy sidecars sometimes have a scalar score but no evidence or only a user/AI rating.
// A Library rule score needs a consistent saved breakdown with at least one contributing rule.
const ruleScoreKeys = new Set(['kills', 'assists', 'multiKill', 'fast', 'strategistKills', 'clutch',
  'teamWipe', 'ult', 'competitive', 'matchWinner', 'survived']);

function savedRuleScore(c: ClipSidecar): number | undefined {
  const breakdown = c.scoreBreakdown;
  if (!breakdown || typeof breakdown !== 'object' || Array.isArray(breakdown)) return undefined;
  let recordedTotal = 0, rules = 0, hasRule = false;
  for (const [key, value] of Object.entries(breakdown)) {
    if (!Number.isFinite(value)) return undefined;
    recordedTotal += value;
    if (key === 'rating' || key === 'aiHype') continue;
    if (!ruleScoreKeys.has(key)) return undefined;
    rules += value;
    if (value !== 0) hasRule = true;
  }
  return hasRule && Number.isFinite(rules) && Number.isFinite(recordedTotal) && recordedTotal === c.score ? rules : undefined;
}

function summarizeMatches(matches: ClipSidecar[]): LibrarySummary {
  const heroes = count(matches.map((c) => heroOf(c)));
  const topHeroes = heroes.length ? heroes.filter((hero) => hero.count === heroes[0].count) : [];
  let detections = 0;
  let bestRuleScore: number | null = null;
  for (const clip of matches) {
    detections += killCount(clip);
    const candidate = savedRuleScore(clip);
    if (candidate !== undefined && (bestRuleScore === null || candidate > bestRuleScore)) bestRuleScore = candidate;
  }
  return { hitDetections: detections || null, topHeroes, bestRuleScore };
}

/** What the filter dropdowns can offer, with how many clips each has. */
export function facetsOf(clips: ClipSidecar[]): LibraryFacets {
  return {
    heroes: count(clips.map((c) => c.hero)),
    maps: count(clips.map((c) => c.match.map)),
    gameTypes: count(clips.map((c) => c.match.gameType)),
    localMatches: count(clips.map((c) => readLocalMatch(c.localMatch)?.reference)),
    favorites: clips.filter((c) => readFavoritedAt(c.favoritedAt) !== undefined).length,
    tags: count(clips.flatMap((c) => c.tags.filter((t) => !t.includes(':')))),
    total: clips.length,
  };
}

interface Entry {
  mtimeMs: number;
  clip: ClipSidecar;
}

function readSidecar(file: string): ClipSidecar | undefined {
  try {
    const c = JSON.parse(fs.readFileSync(file, 'utf8')) as ClipSidecar;
    if (!validSidecar(c)) return undefined;
    // Bad optional grouping metadata should not hide an otherwise usable clip.
    const localMatch = readLocalMatch(c.localMatch);
    if (localMatch) c.localMatch = localMatch;
    else delete c.localMatch;
    const userDetails = readUserDetails(c.userDetails);
    if (userDetails) c.userDetails = userDetails;
    else delete c.userDetails;
    if (readFavoritedAt(c.favoritedAt) === undefined) delete c.favoritedAt;
    // Older clips kept the raw text read off the screen ("CBSBEADPOOL"); show the real hero name.
    // (also hero tags, victim names and repeated kill reports: see clip-clean.ts)
    const migrated = migrateSidecar(c);
    const hero = migrated.hero ?? heroOf(migrated);
    if (hero) migrated.hero = hero;
    return migrated;
  } catch {
    return undefined; // broken or half-written sidecar
  }
}

/** Files may be hand-edited or partially recovered. Never index an unsafe shape. */
function validSidecar(c: any): c is ClipSidecar {
  const obj = (v: any) => v !== null && typeof v === 'object' && !Array.isArray(v);
  const num = (v: any) => typeof v === 'number' && Number.isFinite(v);
  const text = (v: any) => v === undefined || typeof v === 'string';
  if (!obj(c) || c.version !== 1 || typeof c.videoFile !== 'string' || !c.videoFile || typeof c.id !== 'string') return false;
  if (![c.createdAt, c.startTimeEpoch, c.durationMs, c.score].every(num) || !['auto', 'manual'].includes(c.trigger)) return false;
  if (!obj(c.match) || ![c.hero, c.endedMatch, c.match.map, c.match.gameMode, c.match.gameType, c.match.matchId, c.match.outcome].every(text)) return false;
  if (!Array.isArray(c.events) || !c.events.every((e: any) => obj(e) && ['kill', 'assist', 'death'].includes(e.type) && num(e.at) && [e.victim, e.victimHero, e.myHero].every(text))) return false;
  if (!Array.isArray(c.tags) || !c.tags.every((v: any) => typeof v === 'string')) return false;
  if (!obj(c.video) || ![c.video.width, c.video.height, c.video.fps].every(num)) return false;
  if (!Array.isArray(c.audioTracks) || !c.audioTracks.every((a: any) => obj(a) && Number.isInteger(a.index) && a.index >= 0 && ['game', 'mic'].includes(a.label))) return false;
  if (c.rating !== undefined && !num(c.rating)) return false;
  if (c.ai !== undefined && (!obj(c.ai) || !text(c.ai.summary) || !Array.isArray(c.ai.tags) || !c.ai.tags.every((v: any) => typeof v === 'string'))) return false;
  return true;
}

export class Library {
  private entries = new Map<string, Entry>();

  constructor(private getClipsFolder: () => string) {}

  /** Rescan the clips folder. Only sidecars that are new or changed since the last scan are read. */
  refresh(): void {
    const seen = new Set<string>();
    const walk = (dir: string) => {
      let list: fs.Dirent[];
      try {
        list = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of list) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (e.name.endsWith('.json')) {
          seen.add(p);
          let mtimeMs: number;
          try {
            mtimeMs = fs.statSync(p).mtimeMs;
          } catch {
            continue;
          }
          const old = this.entries.get(p);
          if (old && old.mtimeMs === mtimeMs) continue;
          const clip = readSidecar(p);
          if (clip) this.entries.set(p, { mtimeMs, clip });
          else this.entries.delete(p);
        }
      }
    };
    walk(this.getClipsFolder());
    for (const p of [...this.entries.keys()]) if (!seen.has(p)) this.entries.delete(p);
  }

  /** All indexed clips, unsorted. Call refresh() first if files may have changed on disk. */
  all(): ClipSidecar[] {
    return [...this.entries.values()].map((e) => e.clip);
  }

  query(q: ClipQuery = {}): IndexedClipQueryResult {
    this.refresh();
    const all = this.all();
    const matches = filterClips(all, q);
    return { ...pageClips(matches, q), libraryTotal: all.length, summary: summarizeMatches(matches) };
  }

  facets(): LibraryFacets {
    this.refresh();
    return facetsOf(this.all());
  }
}
