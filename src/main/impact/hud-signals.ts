// HUD signals the Impact Overview needs and the clip detector does not read: the state of your
// ultimate icon and every kill-feed row's team colours. Pure functions over the BGRA HUD mosaic
// (see vision/layout.ts), so they run on saved clips and are testable with synthetic frames.
//
// Measured on the owner's private library (2026-12-17, 2584x1080 and 1920x1080, default HUD):
// - Ultimate icon, bottom right. Charging = grey plate with a white number ("83%", or a countdown),
//   no saturated colour. Ready and active = the hero's saturated emblem. Dead/menus = (near) black.
// - Kill feed, top right. Your team's names are blue, the enemy's red/orange; the scorer is on the
//   left, the eliminated player on the right next to their portrait. Rows that involve you have a
//   light background; those are read by the production detector instead and skipped here.

import type { RegionSpec, HudLayout, RegionGeom } from '../vision/layout';
import { findBands } from '../vision/image';
import type { FeedEntry, UltSpan, UltState, UltUse } from '../../shared/impact';

/** Centre of the ultimate icon: 167 HUD units left of the right edge, 1317 down (1440p units). */
export const ULT_REGION: RegionSpec = { id: 'ult', anchor: 'right', x: -197, y: 1287, w: 60, h: 60, scale: 0.75 };

export interface Rgb {
  w: number;
  h: number;
  /** Mosaic pixels per HUD unit. */
  u: number;
  /** RGB triplets, row-major. */
  data: Uint8Array;
}

/** Copies one region out of the BGRA mosaic as RGB. */
export function regionRgb(frame: Uint8Array, layout: HudLayout, g: RegionGeom): Rgb {
  const data = new Uint8Array(g.outW * g.outH * 3);
  const stride = layout.mosaicW * 4;
  for (let y = 0; y < g.outH; y++) {
    let p = (g.outY + y) * stride;
    let q = y * g.outW * 3;
    for (let x = 0; x < g.outW; x++, p += 4, q += 3) {
      data[q] = frame[p + 2];
      data[q + 1] = frame[p + 1];
      data[q + 2] = frame[p];
    }
  }
  return { w: g.outW, h: g.outH, u: g.pxPerUnit, data };
}

// ---------- ultimate icon ----------

export interface UltSample {
  /** Fractions of the icon box: saturated colour, near-white, near-black. */
  sat: number;
  white: number;
  dark: number;
}

export function ultSample(img: Rgb): UltSample {
  let sat = 0, white = 0, dark = 0;
  const n = img.w * img.h;
  for (let i = 0; i < n * 3; i += 3) {
    const r = img.data[i], g = img.data[i + 1], b = img.data[i + 2];
    const max = Math.max(r, g, b), min = Math.min(r, g, b);
    if (max - min > 90 && max > 120) sat++;
    if (min > 185) white++;
    if (max < 70) dark++;
  }
  return { sat: sat / n, white: white / n, dark: dark / n };
}

/**
 * Thresholds from the measurement above: charging 0–1% saturated with 13–46% white (the plate is
 * see-through, so on bright scenery it is not dark); lit 20–100% saturated; hidden ≥85% near-black.
 */
export function classifyUlt(s: UltSample): UltState {
  if (s.dark >= 0.85) return 'hidden';
  if (s.sat >= 0.18) return 'lit';
  if (s.sat <= 0.05 && s.white >= 0.06) return 'charging';
  return 'unknown';
}

export interface UltTimeline {
  spans: UltSpan[];
  uses: UltUse[];
  /** Share of samples where the icon state was known (charging or lit). */
  seenFraction: number;
}

/**
 * Turns per-frame samples into state spans and ultimate uses. A use is a lit span followed by a
 * charging span (unknown/hidden in between allowed). Ultimate charge is kept through death in
 * Marvel Rivals, so lit → dead → charging still means it was used, before or as you died.
 */
export function ultTimeline(samples: Array<{ t: number; s: UltSample }>, frameSec: number, minSpanSec = 0.4): UltTimeline {
  if (!samples.length) return { spans: [], uses: [], seenFraction: 0 };
  const raw = samples.map(({ t, s }) => ({ t, state: classifyUlt(s), s }));
  // Majority over a short window removes one-frame flickers (muzzle flashes, explosions behind the icon).
  const half = 2;
  const states = raw.map((_, i) => {
    const count = new Map<UltState, number>();
    for (let j = Math.max(0, i - half); j <= Math.min(raw.length - 1, i + half); j++) count.set(raw[j].state, (count.get(raw[j].state) ?? 0) + 1);
    return [...count.entries()].sort((a, b) => b[1] - a[1] || (a[0] === raw[i].state ? -1 : 1))[0][0];
  });
  let spans: UltSpan[] = [];
  for (let i = 0; i < raw.length; i++) {
    const last = spans[spans.length - 1];
    if (last && last.state === states[i]) last.end = raw[i].t + frameSec;
    else spans.push({ state: states[i], start: raw[i].t, end: raw[i].t + frameSec });
  }
  // Short spans join the neighbour before them.
  const merged: UltSpan[] = [];
  for (const s of spans) {
    const prev = merged[merged.length - 1];
    if (prev && (s.end - s.start < minSpanSec || prev.state === s.state)) prev.end = s.end;
    else merged.push({ ...s });
  }
  spans = merged;
  const uses: UltUse[] = [];
  for (let i = 0; i < spans.length; i++) {
    if (spans[i].state !== 'lit') continue;
    let j = i + 1;
    let throughDeath = false;
    while (j < spans.length && (spans[j].state === 'unknown' || spans[j].state === 'hidden')) {
      if (spans[j].state === 'hidden' && spans[j].end - spans[j].start >= 1) throughDeath = true;
      j++;
    }
    if (j >= spans.length || spans[j].state !== 'charging') continue;
    const lit = spans[i];
    const inLit = raw.filter((r) => r.t >= lit.start && r.t < lit.end && r.state === 'lit');
    const change = changePoint(inLit, frameSec);
    uses.push({ start: change ?? lit.start, end: spans[j].start, startSeen: change !== undefined, throughDeath });
  }
  const seen = raw.filter((r) => r.state === 'lit' || r.state === 'charging').length;
  return { spans, uses, seenFraction: seen / raw.length };
}

/**
 * The last time inside a lit span where the icon's look changed and stayed changed: ready → active.
 * Undefined when the span looks the same throughout (then only the end of the ultimate is known).
 */
export function changePoint(lit: Array<{ t: number; s: UltSample }>, frameSec: number, before = 1, after = 1.5, minDiff = 0.25): number | undefined {
  const nb = Math.round(before / frameSec), na = Math.round(after / frameSec);
  const mean = (a: typeof lit) => {
    const m = { sat: 0, white: 0, dark: 0 };
    for (const x of a) { m.sat += x.s.sat; m.white += x.s.white; m.dark += x.s.dark; }
    return { sat: m.sat / a.length, white: m.white / a.length, dark: m.dark / a.length };
  };
  const diffAt = (i: number) => {
    const a = mean(lit.slice(i - nb, i)), b = mean(lit.slice(i, i + na));
    return Math.abs(a.sat - b.sat) + Math.abs(a.white - b.white) + Math.abs(a.dark - b.dark);
  };
  let found: number | undefined;
  for (let i = nb; i + na <= lit.length; i++) if (diffAt(i) >= minDiff) found = lit[i].t;
  if (found === undefined) return undefined;
  // Several frames in a row pass around one change; the change itself is where the difference peaks.
  let k = lit.findIndex((x) => x.t === found);
  let best = k, bestD = diffAt(k);
  while (k > nb && diffAt(k - 1) >= minDiff) {
    k--;
    if (diffAt(k) > bestD) [best, bestD] = [k, diffAt(k)];
  }
  return lit[best].t;
}

// ---------- kill feed, all rows ----------

export interface FeedRowSample {
  /** Row centre, mosaic pixels from the region top. */
  y: number;
  scorer: 'ally' | 'enemy';
  blue: number;
  red: number;
  /** Horizontal extents (mosaic px) of the blue and red names: stable while a row slides or fades. */
  bx0: number; bx1: number; rx0: number; rx1: number;
}

// Measured name colours: ally ≈ (120,140,200), enemy ≈ (220,120,110) salmon. Orange scenery
// (≈150,70,25) has green well above blue, which the enemy test rejects.
const isBlueName = (r: number, g: number, b: number) => b >= 150 && b - r >= 45 && b - g >= 30;
const isRedName = (r: number, g: number, b: number) => r >= 170 && r - g >= 55 && g - b <= 30 && b - g <= 25;
const isLightPlate = (r: number, g: number, b: number) => Math.max(r, g, b) >= 165 && Math.max(r, g, b) - Math.min(r, g, b) <= 60;

/** Columns (HUD units) at the right of the feed region holding the victim portrait; ignored. */
export const PORTRAIT_UNITS = 95;

/** Rows in one frame of the feed region where one team's name sits left of the other's. */
export function feedRows(img: Rgb): FeedRowSample[] {
  const { w, h, u, data } = img;
  const x1 = Math.max(1, w - Math.round(PORTRAIT_UNITS * u));
  const counts = new Uint16Array(h);
  const cls = new Uint8Array(w * h); // 1 blue, 2 red, 4 light
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = (y * w + x) * 3;
      const r = data[p], g = data[p + 1], b = data[p + 2];
      let c = 0;
      if (isBlueName(r, g, b)) c = 1;
      else if (isRedName(r, g, b)) c = 2;
      else if (isLightPlate(r, g, b)) c = 4;
      cls[y * w + x] = c;
      if ((c === 1 || c === 2) && x < x1) counts[y]++;
    }
  }
  const out: FeedRowSample[] = [];
  const minPix = Math.max(6, Math.round(30 * u * u));
  for (const band of findBands(counts, 2, Math.max(3, Math.round(6 * u)), Math.round(40 * u), Math.max(1, Math.round(2 * u)))) {
    let light = 0, minX = w, maxX = 0;
    const bxs: number[] = [], rxs: number[] = [];
    for (let y = band.y0; y < band.y1; y++) {
      for (let x = 0; x < x1; x++) {
        const c = cls[y * w + x];
        if (c === 1) bxs.push(x);
        else if (c === 2) rxs.push(x);
        if (c === 1 || c === 2) { minX = Math.min(minX, x); maxX = Math.max(maxX, x); }
      }
    }
    const blue = bxs.length, red = rxs.length;
    if (blue < minPix || red < minPix) continue;
    // Over the whole row width: the light plate extends past the names; white weapon icons are small.
    for (let y = band.y0; y < band.y1; y++) for (let x = 0; x < x1; x++) if (cls[y * w + x] === 4) light++;
    // A light plate means you are in the row: the production detector reads it.
    if (light > 0.3 * (band.y1 - band.y0) * (maxX - minX + 1)) continue;
    bxs.sort((a, b) => a - b);
    rxs.sort((a, b) => a - b);
    const q = (a: number[], f: number) => a[Math.min(a.length - 1, Math.floor(a.length * f))];
    const bcx = q(bxs, 0.5), rcx = q(rxs, 0.5);
    if (Math.abs(bcx - rcx) < 30 * u) continue;
    const scorer = bcx < rcx ? 'ally' : 'enemy';
    // The eliminated player's name is right of the scorer's: drop that colour's stray pixels on the
    // scorer's side (portraits), then use 10th/90th percentiles so a few odd pixels don't move the extents.
    const victimXs = scorer === 'ally' ? rxs.filter((x) => x > bcx) : bxs.filter((x) => x > rcx);
    if (victimXs.length < minPix) continue;
    const [b, r] = scorer === 'ally' ? [bxs, victimXs] : [victimXs, rxs];
    out.push({ y: (band.y0 + band.y1) / 2, scorer, blue, red, bx0: q(b, 0.1), bx1: q(b, 0.9), rx0: q(r, 0.1), rx1: q(r, 0.9) });
  }
  return out;
}

/** How different two rows' name extents are, in HUD units. */
function extentDiff(a: FeedRowSample, b: FeedRowSample, u: number): number {
  return (Math.abs(a.bx0 - b.bx0) + Math.abs(a.bx1 - b.bx1) + Math.abs(a.rx0 - b.rx0) + Math.abs(a.rx1 - b.rx1)) / u;
}

/**
 * Counts kill-feed entries. New entries enter at the top slot and push older rows down (measured
 * 2026-12-17), and rows that share a scorer look almost alike, so instead of following every row this
 * watches the top slot: each time a different row settles there, that is one new entry. A row
 * read slightly differently for a frame or two is recognised from a short memory of recent tops.
 * Limitations, chosen to undercount rather than invent eliminations: entries arriving within one
 * sample count once; a new row that replaces an expired top row without pushing anything down within
 * a short gap is missed; two rows with the same scorer and near-identical name lengths merge.
 * Hand-checked on three private clips (2026-12-17): 12 of 18 entries found, none false.
 */
export class FeedTracker {
  private current?: FeedRowSample;
  private candidate?: { row: FeedRowSample; first: number; hits: number };
  private recent: Array<{ row: FeedRowSample; t: number }> = [];
  private emptySince?: number;
  readonly entries: FeedEntry[] = [];

  constructor(private u: number, private clipStart = 0, private confirm = 2, private memorySec = 10, private sameUnits = 18, private topUnits = 55) {}

  update(rows: FeedRowSample[], t: number): void {
    this.recent = this.recent.filter((r) => t - r.t <= this.memorySec);
    if (!rows.length) { this.emptySince ??= t; return; }
    const cleared = this.emptySince !== undefined && t - this.emptySince >= 0.8;
    this.emptySince = undefined;
    const top = rows.reduce<FeedRowSample | undefined>((m, r) => (!m || r.y < m.y ? r : m), undefined);
    if (!top || top.y > this.topUnits * this.u) return;
    const same = (a: FeedRowSample, b: FeedRowSample) => a.scorer === b.scorer && extentDiff(a, b, this.u) <= this.sameUnits;
    if (this.current && same(top, this.current)) { this.candidate = undefined; this.touch(top, t); return; }
    const known = this.recent.find((r) => same(top, r.row));
    if (known) { this.current = top; this.candidate = undefined; this.touch(top, t); return; }
    // A genuinely new top row pushes the old top down; a fading or misread top row does not.
    const pushedDown = !this.current || cleared || rows.some((r) => r !== top && r.y > top.y && same(r, this.current!));
    if (!pushedDown && !(this.candidate && same(top, this.candidate.row))) return;
    if (this.candidate && same(top, this.candidate.row)) this.candidate.hits++;
    else this.candidate = { row: top, first: t, hits: 1 };
    if (this.candidate.hits >= this.confirm) {
      const c = this.candidate;
      this.current = top;
      this.candidate = undefined;
      this.touch(top, t);
      this.entries.push({ t: c.first, scorer: top.scorer, beforeClip: c.first <= this.clipStart + 0.35 });
    }
  }

  private touch(row: FeedRowSample, t: number): void {
    const r = this.recent.find((x) => x.row.scorer === row.scorer && extentDiff(x.row, row, this.u) <= this.sameUnits);
    if (r) r.t = t;
    else this.recent.push({ row, t });
  }
}
