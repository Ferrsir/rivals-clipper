// Turns what the screen detectors see into the same events Overwolf's GEP sends, so main.ts, the
// streak logic, scoring and the Library work unchanged.
//
// A Final (your final hit) needs ONE thing: a light kill-feed row that reads `YOU -> victim`, your name on the
// LEFT, read by text recognition (an unreadable or unpaired row proves nothing). `X -> YOU` is your death.
// Everything else that shows you took part is an ASSIST, never a Final:
//   1. a new name in the centre KO list with no `YOU -> victim` row paired to it within 1.5 s: the game lists
//      the enemies you helped eliminate there too, so it can't be told from a Final without the row;
//   2. an assist-icon line in the KO list.
// "N PLAYER KO STREAK!" / DOUBLE / PENTA banners count finals AND assists in the game, so they never add a Final
// or an assist: they only keep the clip open ('streak').
//
// Match state: the round/timer bar with blue and red team colours only shows in a real match.
// It appearing = match start; gone for a while or a VICTORY/DEFEAT screen = match end.
// Practice Range = kills with no match bar showing, or the map label saying Practice Range.
//
// Only YOUR finals and assists count, and only while YOU are the one playing:
//   - after your death the camera follows a teammate, and their KO list / kill-feed row would look like
//     yours, so for a while after you die only KOs with your own name in the feed row count;
//   - a light kill-feed row with two names and neither is yours means the game is showing someone
//     else's view (spectating, a replay): the same rule applies for a while;
//   - SPECTATING / REPLAY / RESPAWN text on screen means the same;
//   - the respawn countdown (top left) or the "DEFEATED BY" card (death-screen.ts) means you are dead,
//     whatever the kill feed says: the replay of your death shows your killer's view, with your name in
//     their KO list and feed rows. When the countdown is the first sign (you died right there), a KO
//     in the next 1.5 s still counts (a projectile landing, or the feed being slow); otherwise none do.
// The countdown is also the fastest sign of your own death (the feed row can be read seconds late),
// so it emits the death event, which ends the clip there.
// Pure logic: time comes in with the observations, so it is unit-tested with recorded sequences.

import type { FinalHitEvidence } from '../../shared/types';
import { cleanVictimName } from '../clip-clean';
import type { Observation } from './detectors';
import type { RegionId } from './layout';

/** Object identity links a provisional assist to its eventual Final, even for simultaneous KOs. */
export interface AssistSignal {
  victim?: string;
  unconfirmed?: boolean;
}

export interface EventSink {
  /** Same keys as GEP's match_info events. `at` is when it happened on screen (epoch ms). */
  gameEvent(key: 'kill' | 'death' | 'assist' | 'kill_feed' | 'match_start' | 'match_end' | 'streak' | 'hud', value: unknown, at: number, finalHit?: FinalHitEvidence, replaces?: AssistSignal): void;
  infoUpdate(feature: 'game_info' | 'match_info', key: string, value: unknown): void;
}

export type OcrKind = 'feed' | 'ko' | 'banner' | 'map' | 'outcome' | 'subtitle' | 'status';

export interface OcrWord {
  text: string;
  x0: number;
  x1: number;
  conf: number;
}

export interface OcrResult {
  text: string;
  words: OcrWord[];
}

export interface FusionOptions {
  /** Your in-game name. When empty it is learned from the kill feed. */
  playerName?: string;
  /** A player name explicitly configured by the user, never a name inferred from a HUD row. */
  strictPlayerName?: string;
  /** Whether text recognition is running (without it, pop-ups can only be assists). */
  ocr: boolean;
  strictKills?: boolean;
  pairWindowMs?: number;
  decideAfterMs?: number;
  /** No longer used: a KO with no match bar is the Practice Range straight away. */
  practiceAfterMs?: number;
  matchEndAfterMs?: number;
  /** The match bar has been recognised on this PC before (remembered across sessions). */
  hudVerified?: boolean;
}

export interface FusionCallbacks {
  /** Text recognition wanted for an observation or a region crop. */
  requestOcr?: (req: { id: number; kind: OcrKind }) => void;
  /** Ask the analyzer for a crop of a region with the next frame. */
  wantCrop?: (region: RegionId) => void;
  onHudVerified?: () => void;
  onNameLearned?: (name: string) => void;
}

interface KoItem {
  id: number;
  t: number;
  victim?: string;
  ocrDone: boolean;
  feed?: FeedItem;
  done: boolean;
  /** The line has the assist icon: you helped, someone else got the KO. */
  assist?: boolean;
  /** Counted as an unconfirmed assist (no `YOU -> victim` row); a row read late upgrades it to a Final. */
  asAssist?: AssistSignal;
}

/** A KO stays in the list for a few seconds; the same name again that soon is the same KO seen twice (nobody respawns and dies to you again that fast). */
const SAME_VICTIM_MS = 5000;
/** A KO this soon after your death is still yours (a projectile or a trade). */
const DEATH_GRACE_MS = 1500;
/** After your death, KOs are someone else's (the camera follows a teammate) unless your name is on them. Respawns take about 10 s. */
const DEAD_MS = 10_000;
/** How long one sign of watching someone else (their feed row) holds. */
const WATCH_MS = 8000;
/** Death-screen spans less than this far apart are one death (the Tab scoreboard hides the countdown for a few seconds). */
const DEATH_SCREEN_BRIDGE_MS = 3000;
/** How long after the countdown was last seen you still count as dead (it can be hidden by the scoreboard). */
const DEATH_SCREEN_HOLD_MS = 2000;
/** Text the game shows when you are not the one playing. */
const NOT_PLAYING_WORDS = /\b(SPECTATING|SPECTATOR|SPECTATE|OBSERVING|OBSERVER|REPLAY|RESPAWNING|RESPAWN\s+IN)\b/i;

interface FeedItem {
  id: number;
  strictView?: number;
  t: number;
  ocr?: OcrResult;
  ocrDone: boolean;
  ko?: KoItem;
  done: boolean;
}

interface BannerItem {
  id: number;
  t: number;
  count?: number;
  ocrDone: boolean;
  done: boolean;
}

export const MAP_NAMES = [
  'Yggsgard: Royal Palace', 'Yggsgard: Yggdrasill Path', 'Tokyo 2099: Shin-Shibuya', 'Tokyo 2099: Spider-Islands',
  'Tokyo 2099: Ninomaru', "Intergalactic Empire of Wakanda: Birnin T'Challa", 'Intergalactic Empire of Wakanda: Hall of Djalia',
  'Intergalactic Empire of Wakanda: Imperial Institute of Science', "Hydra Charteris Base: Hell's Heaven",
  'Hydra Charteris Base: Frozen Airfield', 'Klyntar: Symbiotic Surface', 'Klyntar: Celestial Husk',
  'Empire of Eternal Night: Midtown', 'Empire of Eternal Night: Central Park', 'Empire of Eternal Night: Sanctum Sanctorum',
  'Krakoa: Hellfire Gala', 'Arakko', 'Hall of Djalia',
];

const PRACTICE_WORDS = /PRACTICE|TRAINING|TUTORIAL|RANGE/i;

export function normalizeName(s: string): string {
  return s.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

export function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length];
}

/** 0..1, 1 = same after normalising. OCR mixes up I/l/1 and O/0, so those count as equal. */
export function nameSimilarity(a: string, b: string): number {
  const fold = (s: string) => normalizeName(s).replace(/[IL1|]/g, 'I').replace(/[O0Q]/g, 'O').replace(/5/g, 'S').replace(/8/g, 'B');
  const x = fold(a);
  const y = fold(b);
  if (!x || !y) return 0;
  return 1 - levenshtein(x, y) / Math.max(x.length, y.length);
}

/** Letters or digits in a faint OCR word; icons and separators come out as one or two characters of junk. */
const solid = (w: OcrWord) => normalizeName(w.text).length >= 3;
/** Minimum gap, in crop pixels, between your name and other text before its side counts. */
const SIDE_GAP_PX = 40;
/** Your name starting this close to the row's left edge means you are the attacker. */
const LEFT_SLOT_PX = 80;

/**
 * Your name was read but the other name was not (too faint, low confidence): decide from the positions of
 * the remaining text. Names of 3+ characters only, so a row's icons and separators don't count.
 */
export function sideByPosition(words: OcrWord[], mine: OcrWord[]): { mine?: 'attacker' | 'victim'; victim?: string; attacker?: string } {
  const left = Math.min(...mine.map((w) => w.x0));
  const right = Math.max(...mine.map((w) => w.x1));
  const rest = words.filter((w) => !mine.includes(w) && solid(w));
  const after = rest.filter((w) => w.x0 >= right + SIDE_GAP_PX);
  const before = rest.filter((w) => w.x1 <= left - SIDE_GAP_PX);
  if (after.length && !before.length) return { mine: 'attacker', victim: after.filter((w) => w.conf >= 30).map((w) => w.text).join(' ').trim() || undefined };
  // The attacker's name starts in the row's left slot (x about 12 to 40 in the crop); a victim's starts past 140.
  // Your name merged with the icon after it ("Ferrsii_3,)") leaves no gap to measure, but it sits in that slot.
  if (!before.length && !after.length && left <= LEFT_SLOT_PX && rest.some((w) => w.x0 > left)) return { mine: 'attacker' };
  if (before.length && !after.length) return { mine: 'victim', attacker: before.filter((w) => w.conf >= 30).map((w) => w.text).join(' ').trim() || undefined };
  return { mine: undefined };
}

/** Words from OCR that look like part of a player name (icons come out as short junk). */
function nameWords(words: OcrWord[]): OcrWord[] {
  return words.filter((w) => normalizeName(w.text).length >= 3 && w.conf >= 30);
}

/**
 * Strict adapter pilot. Require the exact configured handle at the start of a real row,
 * then a visible position break to a single, clean, different victim. Do not use fuzzy
 * name matching or drop noisy OCR words to force a match. Unknown is safe here.
 */
export function exactHudOpponent(ocr: OcrResult, local: string): string | undefined {
  const key = (s: string) => s.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase();
  const localKey = key(local);
  if (localKey.length < 3 || !/^[\p{L}\p{N}_\- ]+$/u.test(localKey)) return undefined;
  const words = [...ocr.words].sort((a, b) => a.x0 - b.x0);
  if (words.length !== localKey.split(' ').length + 1 ||
      words.some(w => !Number.isFinite(w.x0) || !Number.isFinite(w.x1) || !Number.isFinite(w.conf) ||
        w.x0 < 0 || w.x1 <= w.x0 || w.conf < 80 || !/^[\p{L}\p{N}_\-]+$/u.test(w.text.trim()))) return undefined;
  if (words.some((w, i) => i > 0 && w.x0 < words[i - 1].x1)) return undefined;
  const victimWord = words.at(-1)!;
  const attackerWords = words.slice(0, -1);
  if (key(attackerWords.map(w => w.text.trim()).join(' ')) !== localKey) return undefined;
  const gap = victimWord.x0 - attackerWords.at(-1)!.x1;
  const gapInside = attackerWords.slice(1).map((w, i) => w.x0 - attackerWords[i].x1);
  if (gap < 18 || gapInside.some(x => x * 2 >= gap)) return undefined;
  const victim = victimWord.text.trim();
  return key(victim) !== localKey && key(victim).length >= 3 ? victim : undefined;
}

export class ScreenFusion {
  kills = 0;
  deaths = 0;
  inMatch = false;
  practice = false;
  playerName?: string;
  private kos: KoItem[] = [];
  private feed: FeedItem[] = [];
  private banners: BannerItem[] = [];
  private lastKillAt = -Infinity;
  private recentVictims: Array<{ name: string; at: number; assist?: AssistSignal }> = [];
  assists = 0;
  /** Of `assists`, how many were KO-list pop-ups with no `YOU -> victim` feed row. */
  unconfirmedAssists = 0;
  private hudSeenAt = -Infinity;
  private hudLostAt = -Infinity;
  private hudWindow: Array<{ t: number; v: boolean }> = [];
  private matchStartAt = -Infinity;
  private outcomeUntil = -Infinity;
  private nextOutcomeAt = 0;
  private nextSubtitleAt = 0;
  private subtitleHero?: { name: string; view: number };
  private mapRequests: number[] = [];
  private mapKnown = false;
  private hudVerified: boolean;
  private startedAt?: number;
  /** Words seen in your feed rows, to learn your name. */
  private nameVotes = new Map<string, number>();
  /** When you last died (your name on the right of a feed row). */
  private deadAt = -Infinity;
  /** Until when the screen is showing someone else's view. */
  private watchingUntil = -Infinity;
  /** The death screen (respawn countdown or "DEFEATED BY" card) seen now: since when, last seen, and whether you died right there. */
  private deathScreen?: { since: number; lastSeen: number; fresh: boolean };
  private deathSignRun = 0;
  private deathSignFirst?: { t: number; countdown: boolean; card: boolean };
  private lastClearAt = -Infinity;
  /** Last frame the match bar was on screen, and where the bar's current absence started. */
  private hudRawSeenAt = -Infinity;
  private hudGoneReported = false;
  private nextStatusAt = 0;
  private nextMapPollAt = 0;
  /** The map label said Practice Range: stay in practice even if something looks like a match bar. */
  private practiceByLabel = false;
  /** KOs and assists that were seen but not counted because you weren't the one playing. */
  ignored = 0;
  private feedRowsRead = 0;
  private o: Required<Omit<FusionOptions, 'playerName' | 'strictPlayerName' | 'hudVerified'>>;
  private strictPlayerName?: string;
  // Kept separate from legacy playing() so delayed OCR cannot restore a lost proof context.
  private strictView = 0;
  private strictWatchLatched = false;
  private strictDeathUntil = -Infinity;
  private strictHudVisible = false;
  private strictHudAt = -Infinity;

  constructor(private sink: EventSink, opts: FusionOptions, private cb: FusionCallbacks = {}) {
    this.playerName = opts.playerName?.trim() || undefined;
    this.strictPlayerName = opts.strictPlayerName?.trim() || undefined;
    this.hudVerified = !!opts.hudVerified;
    this.o = {
      ocr: opts.ocr,
      strictKills: opts.strictKills ?? false,
      pairWindowMs: opts.pairWindowMs ?? 1500,
      decideAfterMs: opts.decideAfterMs ?? 700,
      practiceAfterMs: opts.practiceAfterMs ?? 90_000,
      matchEndAfterMs: opts.matchEndAfterMs ?? 45_000,
    };
  }

  /** The name used in kill_feed events and sent as player_name. */
  get me(): string {
    return this.playerName ?? 'You';
  }

  begin(t: number): void {
    this.startedAt = t;
    this.sink.infoUpdate('game_info', 'player_name', this.me);
  }

  onObservation(o: Observation): void {
    if (this.startedAt === undefined) this.begin(o.t);
    switch (o.kind) {
      case 'ko-line': {
        const item: KoItem = { id: o.id, t: o.t, ocrDone: !this.o.ocr, done: false, assist: o.assist };
        this.kos.push(item);
        // An assist has no feed row of yours (someone else's name is on the left).
        const f = o.assist ? undefined : this.feed.find((x) => !x.ko && !x.done && Math.abs(x.t - o.t) <= this.o.pairWindowMs);
        if (f) this.pair(item, f);
        if (this.o.ocr) this.cb.requestOcr?.({ id: o.id, kind: 'ko' });
        break;
      }
      case 'feed-row': {
        const item: FeedItem = {
          id: o.id, t: o.t, ocrDone: !this.o.ocr, done: false,
          strictView: this.canProveView(o.t) ? this.strictView : undefined,
        };
        this.feed.push(item);
        // A KO already counted (as an unconfirmed assist) is not paired here: a row read late upgrades it in tick().
        const k = this.kos.find((x) => !x.feed && !x.assist && !x.done && Math.abs(x.t - o.t) <= this.o.pairWindowMs);
        if (k) this.pair(k, item);
        if (this.o.ocr) this.cb.requestOcr?.({ id: o.id, kind: 'feed' });
        break;
      }
      case 'banner':
        this.banners.push({ id: o.id, t: o.t, ocrDone: !this.o.ocr, done: false });
        if (this.o.ocr) this.cb.requestOcr?.({ id: o.id, kind: 'banner' });
        break;
      case 'hud':
        this.onDeathScreen(o.t, !!o.countdown, !!o.deathCard);
        this.onHud(o.t, o.matchHud);
        break;
      case 'crop':
        if (this.o.ocr && (o.region === 'map' || o.region === 'outcome' || o.region === 'subtitle' || o.region === 'status')) this.cb.requestOcr?.({ id: o.t, kind: o.region });
        break;
    }
  }

  onOcr(kind: OcrKind, id: number, r: OcrResult | undefined, now: number): void {
    switch (kind) {
      case 'ko': {
        const k = this.kos.find((x) => x.id === id);
        if (!k) return;
        k.ocrDone = true;
        const words = r ? nameWords(r.words) : [];
        if (words.length) k.victim = words.map((w) => w.text).join(' ').trim();
        break;
      }
      case 'feed': {
        const f = this.feed.find((x) => x.id === id);
        if (!f) return;
        f.ocrDone = true;
        f.ocr = r;
        if (r) this.learnName(r);
        if (r && this.foreignRow(r)) this.markWatching(f.t, WATCH_MS, 'someone else\'s kill-feed row');
        // The decision timeout can precede OCR on a busy machine.
        if (f.done && f.ko?.done && r) {
          const sides = this.sidesOf(r);
          if (sides?.mine === 'victim') {
            f.ko.feed = undefined;
            f.ko = undefined;
            this.emitDeath(f.t, sides.attacker);
          } else if (sides?.mine === 'attacker' && f.ko.asAssist) {
            if (this.matchesVictim(f.ko, sides.victim)) {
              this.confirmLateRow(f.ko, f, sides.victim, now);
            } else {
              // Timing paired unrelated events. Let tick match the row again using its victim.
              f.ko.feed = undefined;
              f.ko = undefined;
              f.done = false;
            }
          }
        }
        break;
      }
      case 'banner': {
        const b = this.banners.find((x) => x.id === id);
        if (!b) return;
        b.ocrDone = true;
        // OCR often garbles the middle on busy backgrounds ("5 PLAYSRHRBTREAK!", "5 PlWERHE-STREAK!" on 2026-11-09).
        const m = r?.text.match(/\b(\d{1,2})\s*PL[A-Z]{2}[\s\S]{0,14}?TREAK\b/i);
        if (m) b.count = Number(m[1]);
        // The multi-kill callout: DOUBLE / TRIPLE / QUAD / PENTA / HEXA.
        const word = r?.text.match(/\b(DOUBLE|TRIPLE|QUAD(?:RA)?|PENTA|HEXA)\b/i)?.[1].toUpperCase();
        if (word) b.count = { DOUBLE: 2, TRIPLE: 3, QUAD: 4, QUADRA: 4, PENTA: 5, HEXA: 6 }[word];
        // Not a streak banner after all (another message in the same place).
        if (r && r.text.trim() && !/KO|TREAK|PLAYER|DOUBLE|TRIPLE|QUAD|PENTA|HEXA/i.test(r.text)) b.done = true;
        break;
      }
      case 'map': {
        const text = r?.text ?? '';
        if (PRACTICE_WORDS.test(text)) {
          this.practiceByLabel = true;
          this.enterPractice(now, 'map label');
        }
        const best = bestMap(text);
        // A real map name: whatever said Practice Range before is over.
        if (best) this.practiceByLabel = false;
        if (best && !this.mapKnown) {
          this.mapKnown = true;
          this.sink.infoUpdate('match_info', 'map', best);
        }
        break;
      }
      case 'subtitle': {
        // Subtitle crop IDs are frame timestamps. Old OCR may finish after a life or match change.
        if (!this.playerName || !r || this.hudGoneReported || id < Math.max(this.deadAt, this.matchStartAt, this.hudLostAt)) break;
        // Only a speaker explicitly associated with our exact player name can identify us.
        const escaped = this.playerName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const match = r.text.match(new RegExp('(?:^|\\n)\\s*([A-Z][A-Z &-]{2,35})\\s*\\(' + escaped + '\\)\\s*:', 'i'));
        const hero = match?.[1].trim().toUpperCase();
        if (hero && (hero !== this.subtitleHero?.name || this.subtitleHero.view !== this.strictView)) {
          this.subtitleHero = { name: hero, view: this.strictView };
          this.sink.infoUpdate('game_info', 'local_hero', hero);
        }
        break;
      }
      case 'status': {
        if (r && NOT_PLAYING_WORDS.test(r.text)) this.markWatching(now - 1000, 4000, 'spectating text');
        break;
      }
      case 'outcome': {
        const text = (r?.text ?? '').toUpperCase();
        const outcome = /VICTORY/.test(text) ? 'Victory' : /DEFEAT/.test(text) ? 'Defeat' : /DRAW/.test(text) ? 'Draw' : undefined;
        if (outcome) {
          this.outcomeUntil = -Infinity;
          if (this.inMatch) this.endMatch(now);
          this.sink.infoUpdate('match_info', 'match_outcome', outcome);
        }
        break;
      }
    }
    this.tick(now);
  }

  /** Call often (every frame). Emits the events whose evidence is complete. */
  tick(now: number): void {
    if (this.o.ocr && now >= this.nextSubtitleAt) {
      this.nextSubtitleAt = now + 1000;
      this.cb.wantCrop?.('subtitle');
    }
    if (this.o.ocr && this.inMatch && now >= this.nextStatusAt) {
      this.nextStatusAt = now + 1000;
      this.cb.wantCrop?.('status');
    }
    // Outside a match, read the map label every few seconds, so the Practice Range is known before the first KO.
    if (this.o.ocr && !this.inMatch && now >= this.nextMapPollAt) {
      this.nextMapPollAt = now + (this.practice ? 5000 : 2500);
      this.cb.wantCrop?.('map');
    }
    for (const k of this.kos) {
      if (k.done) continue;
      // When it may not be you playing, the feed row is what proves the KO is yours: give it time to show and be read.
      const doubt = this.notPlaying(k.t) && !k.assist;
      // Without a paired feed row a KO can't be a Final yet: give the row the whole pairing window to show up.
      const waitMs = k.assist ? this.o.decideAfterMs : !k.feed ? this.o.pairWindowMs + 100 : doubt ? 2500 : !k.feed.ocrDone ? 2000 : this.o.decideAfterMs;
      const ready = (k.ocrDone && (k.assist || (!!k.feed && k.feed.ocrDone))) || now - k.t >= waitMs;
      if (!ready) continue;
      k.done = true;
      if (k.assist) {
        if (this.notPlaying(k.t)) this.ignore(k.t, 'assist', k.victim);
        else this.emitAssist(k.t, k.victim);
        continue;
      }
      // A trade: the feed row paired with this KO is actually your death. Count both.
      if (k.feed?.ocr && this.sidesOf(k.feed.ocr)?.mine === 'victim') {
        const death = k.feed;
        death.ko = undefined;
        death.done = true;
        this.emitDeath(death.t, this.sidesOf(death.ocr!)?.attacker);
        k.feed = undefined;
        const other = this.feed.find((x) => !x.ko && !x.done && x !== death && Math.abs(x.t - k.t) <= this.o.pairWindowMs);
        if (other) {
          this.pair(k, other);
          // Its row hasn't been read yet: decide once it has (or the wait runs out).
          if (!other.ocrDone && now - k.t < 2000) {
            k.done = false;
            continue;
          }
        }
      }
      if (k.feed) k.feed.done = true;
      const row = k.feed?.ocr;
      if (row && this.foreignRow(row)) {
        // The row next to this KO has someone else's name: it is their KO, shown because you're watching them.
        this.markWatching(k.t, WATCH_MS, 'someone else\'s kill-feed row');
        this.ignore(k.t, 'kill', k.victim);
        continue;
      }
      // The death screen beats the feed: in the replay of your death your name is on your killer's KO.
      if (this.deadOnScreen(k.t)) {
        this.ignore(k.t, 'kill', k.victim, 'death screen (you were dead)');
        continue;
      }
      const finalHit = !this.notPlaying(k.t) && k.feed ? this.observedFinalHit(k.feed, now) : undefined;
      const mine = !!row && this.sidesOf(row)?.mine === 'attacker';
      if (mine) this.playing(k.t);
      else if (this.notPlaying(k.t)) {
        this.ignore(k.t, 'kill', k.victim);
        continue;
      }
      const victim = k.victim ?? (row ? this.sidesOf(row)?.victim : undefined);
      if (!mine) {
        // No `YOU -> victim` row: you took part (the game listed the KO for you) but a Final is not proven.
        k.asAssist = this.emitAssist(k.t, victim, true);
        continue;
      }
      this.emitKill(k.t, finalHit?.victim ?? victim, finalHit);
    }
    for (const f of this.feed) {
      if (f.done || f.ko) continue;
      const settled = now - f.t >= this.o.pairWindowMs + 100 && f.ocrDone;
      if (!settled && now - f.t < this.o.pairWindowMs + this.o.decideAfterMs + 1500) continue;
      f.done = true;
      const sides = f.ocr ? this.sidesOf(f.ocr) : undefined;
      if (sides?.mine === 'attacker') {
        // Same KO as a KO-list name that had no row of its own (e.g. it was paired with a death).
        const k = this.kos.find((x) => !x.feed && !x.assist && (!x.done || x.asAssist) &&
          Math.abs(x.t - f.t) <= this.o.pairWindowMs &&
          this.matchesVictim(x, sides.victim));
        if (k?.asAssist) this.confirmLateRow(k, f, sides.victim, now);
        else if (k) this.pair(k, f);
        else if (this.deadOnScreen(f.t)) this.ignore(f.t, 'kill', sides.victim, 'death screen (you were dead)');
        else {
          const finalHit = !this.notPlaying(f.t) ? this.observedFinalHit(f, now) : undefined;
          this.playing(f.t);
          this.emitKill(f.t, finalHit?.victim ?? sides.victim, finalHit);
        }
      } else if (sides?.mine === 'victim') {
        this.emitDeath(f.t, sides.attacker);
      }
      // Unknown: without your name we can't tell a KO from a death, so nothing is claimed.
    }
    for (const b of this.banners) {
      if (b.done) continue;
      if (!b.count) {
        if (b.ocrDone || now - b.t > 4000) b.done = true;
        continue;
      }
      b.done = true;
      if (this.notPlaying(b.t)) continue;
      // The game says the streak is still going: the clipper keeps the clip open for the next kill.
      // (Only "the streak goes on" is used: the digit itself is sometimes misread, a "5" as "9" on 2026-11-09 22:35.)
      // The game's streak counts assists as well as Finals, so a banner never adds a Final (or an assist) here.
      if (b.count >= 2) this.sink.gameEvent('streak', b.count, b.t);
    }
    // Forget old evidence.
    const keep = now - 15_000;
    this.kos = this.kos.filter((k) => !k.done || k.t > keep);
    this.feed = this.feed.filter((f) => !f.done || f.t > keep);
    this.banners = this.banners.filter((b) => !b.done || b.t > keep);

    // Match end when the bar has been gone long enough.
    if (this.inMatch && now - this.hudSeenAt >= this.o.matchEndAfterMs) this.endMatch(now);
    // While the bar is gone right after a match, look for VICTORY / DEFEAT once a second.
    if (this.o.ocr && now < this.outcomeUntil && now >= this.nextOutcomeAt) {
      this.nextOutcomeAt = now + 1000;
      this.cb.wantCrop?.('outcome');
    }
    if (this.o.ocr && !this.mapKnown && this.mapRequests.length && now >= this.mapRequests[0]) {
      this.mapRequests.shift();
      this.cb.wantCrop?.('map');
    }
  }

  // ---------- internals ----------

  private pair(k: KoItem, f: FeedItem): void {
    k.feed = f;
    f.ko = k;
  }

  private canProveView(at: number): boolean {
    return this.inMatch && !this.practice && !this.strictWatchLatched && at >= this.strictDeathUntil &&
      at >= this.matchStartAt && this.strictHudVisible && at - this.strictHudAt <= 2500;
  }

  private observedFinalHit(f: FeedItem, now: number): FinalHitEvidence | undefined {
    if (!f.ocr || !this.strictPlayerName || f.strictView !== this.strictView ||
        !this.canProveView(now) || f.t < this.matchStartAt || now - f.t > 5000) return undefined;
    const victim = exactHudOpponent(f.ocr, this.strictPlayerName);
    if (!victim) return undefined;
    return { source: 'local-hud-kill-feed', rowId: f.id, victim };
  }

  private matchesVictim(k: KoItem, victim: string | undefined): boolean {
    return !k.victim || !victim || nameSimilarity(k.victim, victim) >= 0.8;
  }

  private confirmLateRow(k: KoItem, f: FeedItem, victim: string | undefined, now: number): void {
    this.pair(k, f);
    if (this.deadOnScreen(k.t)) return;
    const proof = !this.notPlaying(f.t) ? this.observedFinalHit(f, now) : undefined;
    this.playing(f.t);
    this.emitKill(k.t, proof?.victim ?? victim ?? k.victim, proof, k.asAssist);
    k.asAssist = undefined;
  }

  private emitKill(at: number, rawVictim: string | undefined, finalHit?: FinalHitEvidence, replaces?: AssistSignal): void {
    // Bot rows read as "ilk DEADPQOOL-Easy": snap them to the roster before they are compared or stored.
    const victim = rawVictim === undefined || finalHit ? rawVictim : cleanVictimName(rawVictim) ?? rawVictim;
    if (this.o.strictKills && (!victim || normalizeName(victim).length < 3)) return;
    // You can't KO yourself: a "kill" whose victim is your own name is your death row read a second time
    // (seen on every death in the 2026-11-09 log), and it clipped the death and the spectating after it.
    if (victim && this.isMyName(victim)) {
      this.ignore(at, 'kill', victim, 'your own death');
      return;
    }
    if (victim && this.sameVictimAgain(victim, at, undefined, replaces)) return;
    if (replaces) {
      this.assists--;
      this.unconfirmedAssists--;
      this.recentVictims = this.recentVictims.filter((v) => v.assist !== replaces);
    }
    this.checkPractice(at);
    this.lastKillAt = at;
    this.kills++;
    this.sink.gameEvent(
      'kill_feed',
      { attacker: this.me, victim: victim || undefined, attacker_is_teammate: true, victim_is_teammate: false },
      at,
    );
    this.sink.gameEvent('kill', this.kills, at, finalHit, replaces);
  }

  /** True when this name was KO'd moments ago: the HUD showed the same KO twice (it moved, or flickered). */
  private sameVictimAgain(victim: string, at: number, assist?: AssistSignal, replaces?: AssistSignal): boolean {
    this.recentVictims = this.recentVictims.filter((v) => at - v.at < SAME_VICTIM_MS);
    if (normalizeName(victim).length >= 3 && this.recentVictims.some((v) => (!replaces || v.assist !== replaces) && (nameSimilarity(v.name, victim) >= 0.8 || (this.o.strictKills && Math.abs(at - v.at) < 1500 && nameSimilarity(v.name.split(/\s+/).at(-1)!, victim.split(/\s+/).at(-1)!) >= 0.65) || (this.o.strictKills && (normalizeName(v.name).includes(normalizeName(victim)) || normalizeName(victim).includes(normalizeName(v.name))))))) return true;
    this.recentVictims.push({ name: victim, at, assist });
    return false;
  }

  private emitAssist(at: number, rawVictim: string | undefined, unconfirmed = false): AssistSignal | undefined {
    const victim = rawVictim === undefined ? undefined : cleanVictimName(rawVictim) ?? rawVictim;
    if (victim && this.isMyName(victim)) {
      this.ignore(at, 'assist', victim, 'your own death');
      return;
    }
    if (unconfirmed && this.o.strictKills && (!victim || normalizeName(victim).length < 3)) return;
    const signal: AssistSignal = { victim: victim || undefined, ...(unconfirmed ? { unconfirmed: true } : {}) };
    // The same name again moments later is the same KO listed twice (it moved, or flickered).
    if (victim && this.sameVictimAgain(victim, at, signal)) return;
    this.checkPractice(at);
    this.assists++;
    if (unconfirmed) this.unconfirmedAssists++;
    this.sink.gameEvent('assist', signal, at);
    return signal;
  }

  private emitDeath(at: number, attacker: string | undefined): void {
    // Already reported from the death screen (the feed row is often read later, or not at all).
    const ds = this.deathScreen;
    if (ds && at >= ds.since - DEATH_SCREEN_BRIDGE_MS && at <= ds.lastSeen + DEATH_SCREEN_BRIDGE_MS) return;
    this.strictView++;
    this.strictDeathUntil = Math.max(this.strictDeathUntil, at + DEAD_MS);
    this.deadAt = Math.max(this.deadAt, at);
    this.deaths++;
    this.sink.gameEvent('kill_feed', { attacker: attacker || undefined, victim: this.me, attacker_is_teammate: false, victim_is_teammate: true }, at);
    this.sink.gameEvent('death', this.deaths, at);
  }

  /** True when the screen at `t` is probably not your own view: you're dead, spectating or watching a replay. */
  notPlaying(t: number): boolean {
    if (t > this.deadAt + DEATH_GRACE_MS && t < this.deadAt + DEAD_MS) return true;
    return t < this.watchingUntil || this.deadOnScreen(t);
  }

  /**
   * True when the respawn countdown or the "DEFEATED BY" card says you were dead at `t`. A KO in the first
   * 1.5 s of a death seen as it happened still counts; one during a death that was already under way doesn't.
   */
  deadOnScreen(t: number): boolean {
    const ds = this.deathScreen;
    if (!ds) return false;
    const from = ds.fresh ? ds.since + DEATH_GRACE_MS : ds.since - 250;
    // At least a whole respawn (about 10 s): the Tab scoreboard can hide the countdown for longer than a moment,
    // and a clear frame can't tell "respawned" from "scoreboard open".
    return t > from && t <= Math.max(ds.lastSeen + DEATH_SCREEN_HOLD_MS, ds.since + DEAD_MS);
  }

  /** Called every frame with whether the countdown and the card are on screen. */
  private onDeathScreen(t: number, countdown: boolean, card: boolean): void {
    if (!countdown && !card) {
      this.deathSignRun = 0;
      this.deathSignFirst = undefined;
      this.lastClearAt = t;
      return;
    }
    this.deathSignRun++;
    if (this.deathSignRun === 1) {
      this.strictView++;
      this.deathSignFirst = { t, countdown, card };
    }
    this.strictDeathUntil = Math.max(this.strictDeathUntil, t + DEAD_MS);
    const ds = this.deathScreen;
    if (ds && t - ds.lastSeen <= DEATH_SCREEN_BRIDGE_MS) {
      if (this.deathSignRun >= 2) ds.lastSeen = t;
      return;
    }
    // One frame could be a fluke: wait for the second.
    if (this.deathSignRun < 2 || !this.deathSignFirst) return;
    const first = this.deathSignFirst;
    // You died right there: the countdown appeared (without the replay's card) just after a clear frame.
    const fresh = first.countdown && !first.card && first.t - this.lastClearAt <= 1000;
    // The feed already reported this death. Respawns take about 10 s, and the scoreboard can hide the countdown
    // for most of that, so a sign within that time of the feed's death is the same death.
    const known = t - this.deadAt < DEAD_MS && first.t - this.deadAt >= -DEATH_SCREEN_BRIDGE_MS;
    this.deathScreen = { since: first.t, lastSeen: t, fresh };
    this.sink.infoUpdate('match_info', 'not_playing', fresh ? 'respawn countdown (you died)' : 'death screen');
    // The feed may already have reported this death; otherwise this is the first (and fastest) sign of it.
    if (!known) {
      this.deadAt = first.t;
      this.deaths++;
      this.sink.gameEvent('kill_feed', { attacker: undefined, victim: this.me, attacker_is_teammate: false, victim_is_teammate: true }, first.t);
      this.sink.gameEvent('death', this.deaths, first.t);
    }
  }

  private markWatching(t: number, ms: number, why: string): void {
    // Neither a row that arrived late nor merely waiting out the legacy timer proves
    // that the user controls this view again. Keep strict proof blocked this session.
    if (!this.strictWatchLatched) this.strictView++;
    this.strictWatchLatched = true;
    if (t + ms <= this.watchingUntil) return;
    if (this.watchingUntil < t) this.sink.infoUpdate('match_info', 'not_playing', why);
    this.watchingUntil = t + ms;
  }

  /** A KO with your own name on it: you're clearly playing again (respawned, back from spectating). */
  private playing(t: number): void {
    // A KO right as you die (a projectile landing after) is yours too, but it doesn't mean you've respawned.
    if (t > this.deadAt + DEATH_GRACE_MS) this.deadAt = -Infinity;
    if (t >= this.watchingUntil - WATCH_MS) this.watchingUntil = -Infinity;
  }

  private ignore(t: number, what: 'kill' | 'assist', victim: string | undefined, reason = 'not your view (dead, spectating or a replay)'): void {
    this.ignored++;
    this.sink.infoUpdate('match_info', 'ignored_ko', { what, victim, at: t, reason });
  }

  /** True when `text` reads as your own name (or one of its words), allowing for misreads. */
  private isMyName(text: string): boolean {
    const name = this.playerName;
    if (!name || normalizeName(text).length < 3) return false;
    if (nameSimilarity(text, name) >= 0.7) return true;
    const parts = name.split(/\s+/).filter((p) => normalizeName(p).length >= 3);
    return parts.length > 1 && parts.some((p) => nameSimilarity(text, p) >= 0.85);
  }

  /** A feed row with two names and neither of them yours: someone else's row, highlighted because the game is showing their view. */
  private foreignRow(r: OcrResult): boolean {
    const name = this.playerName;
    if (!name) return false;
    const words = nameWords(r.words).filter((w) => w.conf >= 60);
    if (words.length < 2) return false;
    const all = nameWords(r.words);
    const parts = name.split(/\s+/).filter((p) => normalizeName(p).length >= 3);
    // Lenient here: anything a bit like your name means it may be your row, misread.
    if (all.some((w) => nameSimilarity(w.text, name) >= 0.5 || parts.some((p) => nameSimilarity(w.text, p) >= 0.6))) return false;
    const xs = words.map((w) => (w.x0 + w.x1) / 2);
    return Math.max(...xs) - Math.min(...xs) >= 60;
  }

  /** Which side of a feed row is you, from the OCR words and your (known or learned) name. */
  private sidesOf(r: OcrResult): { mine?: 'attacker' | 'victim'; attacker?: string; victim?: string } | undefined {
    const words = nameWords(r.words);
    if (!r.words.length) return undefined;
    const name = this.playerName;
    if (!name) return undefined;
    // Your name may be several words; score each word against the name and its parts.
    const parts = name.split(/\s+/).filter((p) => normalizeName(p).length >= 2);
    const isMine = (w: OcrWord) => nameSimilarity(w.text, name) >= 0.7 || parts.some((p) => normalizeName(p).length >= 3 && nameSimilarity(w.text, p) >= 0.75);
    let mine = words.filter(isMine);
    // Your name on a busy background often reads with a very low confidence ("FFerrsir", conf 0): a close
    // spelling match is still your name. Its position in the row is what decides the side.
    if (!mine.length) mine = r.words.filter((w) => solid(w) && w.conf < 30 && isMine(w));
    const other = words.filter((w) => !mine.includes(w));
    if (!mine.length) return undefined;
    const mineX = mine.reduce((s, w) => s + (w.x0 + w.x1) / 2, 0) / mine.length;
    const otherText = other.map((w) => w.text).join(' ').trim() || undefined;
    // The other name was too faint to read, but where text sits around yours still says which side you are on:
    // text to the right of your name only = you are on the left (the attacker); text to the left only = the victim.
    if (!other.length) return sideByPosition(r.words, mine);
    const otherX = other.reduce((s, w) => s + (w.x0 + w.x1) / 2, 0) / other.length;
    return mineX < otherX ? { mine: 'attacker', victim: otherText } : { mine: 'victim', attacker: otherText };
  }

  /** Your name is the word that shows up in (almost) every one of your feed rows. */
  private learnName(r: OcrResult): void {
    if (this.playerName) return;
    const seen = new Set(nameWords(r.words).map((w) => normalizeName(w.text)));
    if (!seen.size) return;
    this.feedRowsRead++;
    for (const w of seen) this.nameVotes.set(w, (this.nameVotes.get(w) ?? 0) + 1);
    if (this.feedRowsRead < 4) return;
    let best = '';
    let votes = 0;
    for (const [w, n] of this.nameVotes) if (n > votes) [best, votes] = [w, n];
    if (votes >= 4 && votes / this.feedRowsRead >= 0.7) {
      // Use the spelling OCR gave for that word.
      const word = r.words.find((w) => normalizeName(w.text) === best)?.text ?? best;
      this.playerName = word;
      this.sink.infoUpdate('game_info', 'player_name', word);
      this.cb.onNameLearned?.(word);
    }
  }

  private onHud(t: number, visible: boolean): void {
    if (this.strictHudVisible && !visible) this.strictView++;
    this.strictHudVisible = visible;
    this.strictHudAt = t;
    if (visible) this.hudRawSeenAt = t;
    this.hudWindow.push({ t, v: visible });
    while (this.hudWindow.length && this.hudWindow[0].t < t - 3000) this.hudWindow.shift();
    const share = this.hudWindow.filter((h) => h.v).length / this.hudWindow.length;
    const present = this.hudWindow.length >= 3 && share >= 0.4;
    if (present) {
      this.hudSeenAt = t;
      if (this.hudGoneReported && this.inMatch) this.sink.gameEvent('hud', true, t);
      this.hudGoneReported = false;
      if (!this.hudVerified) {
        this.hudVerified = true;
        this.cb.onHudVerified?.();
      }
      // The label said Practice Range: something that looks like a match bar there doesn't make it a match.
      // A real map name on the label (read every few seconds outside a match) ends that.
      if (!this.inMatch && !this.practiceByLabel) this.startMatch(t);
    } else if (this.inMatch && this.hudLostAt < this.hudSeenAt) {
      // The bar just went away: the match may be over. Check for the result screen for a while.
      this.hudLostAt = t;
      this.outcomeUntil = t + 20_000;
      // A round change or the end of the match (2026-11-09 18:42: a clip ran on into "CONTROL KRAKOA").
      // Reported from the first frame without the bar, so a clip can end there.
      this.hudGoneReported = true;
      this.sink.gameEvent('hud', false, Number.isFinite(this.hudRawSeenAt) ? Math.min(t, this.hudRawSeenAt + 1) : t);
    }
  }

  private startMatch(t: number): void {
    this.strictView++;
    this.inMatch = true;
    this.practice = false;
    this.matchStartAt = t;
    this.kills = 0;
    this.deaths = 0;
    this.mapKnown = false;
    this.sink.gameEvent('match_start', undefined, t);
    if (this.o.ocr) this.mapRequests = [t + 2000, t + 8000, t + 20_000, t + 45_000];
  }

  private endMatch(t: number): void {
    this.strictView++;
    this.inMatch = false;
    this.sink.gameEvent('match_end', undefined, t);
  }

  /** A KO with no match bar on screen is not a real match: the Practice Range (or another mode with no score). */
  private checkPractice(t: number): void {
    if (this.inMatch || this.practice) return;
    this.enterPractice(t, 'no match bar');
  }

  private enterPractice(t: number, why: string): void {
    if (this.practice) return;
    // The label is the strongest sign; without it, a match bar on screen means a real match.
    if (why !== 'map label' && this.inMatch && this.hudSeenAt > t - 10_000) return;
    this.strictView++;
    this.inMatch = false;
    this.practice = true;
    this.kills = 0;
    this.sink.gameEvent('match_start', undefined, t);
    this.sink.infoUpdate('game_info', 'game_type', 'Practice');
  }
}

export function bestMap(text: string): string | undefined {
  const t = normalizeName(text);
  if (t.length < 5) return undefined;
  let best: string | undefined;
  let score = 0;
  for (const m of MAP_NAMES) {
    // The label may show only the second half ("Hall of Djalia") or be cut off.
    for (const cand of [m, m.split(':').pop() ?? m]) {
      const c = normalizeName(cand);
      if (c.length < 5) continue;
      const s = t.includes(c) ? 1 : nameSimilarity(t.slice(0, c.length + 4), c);
      if (s > score) [best, score] = [m, s];
    }
  }
  return score >= 0.72 ? best : undefined;
}
