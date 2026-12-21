// Turns a planned timeline into ffmpeg jobs.
//
// Stage A, once per clip: cut the clip's segments out of the source in one decode, crop to the
// output shape, apply per-segment speed (with frame blending for slow-mo and motion blur for
// speed-ups) and write a lossless-ish intermediate with game and mic audio on separate tracks.
// Intermediates are cached by content hash, so changing effects or music doesn't redo this.
//
// Stage B, once per export: join the intermediates, then add everything keyed to output time
// (zoom punches, shake, flashes, colour split, afterimage trails, grade, captions, fade) and mix
// game + mic + music (+ impact sounds), ducking the music while you talk, loudness-normalised.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { overlayFilters } from './overlay';
import { FEED_SLOTS } from './feed-rows';
import type { FeedRow, ImageOverlay, OutroText, ExportFormat, IntroCard, Mix, ReelClip, StyleRecipe, Timeline, TimelineSegment } from '../../shared/studio';

export interface Size {
  width: number;
  height: number;
}

export interface FfJob {
  /** Arguments after the ffmpeg binary. */
  args: string[];
  /** Filter graph, written to a file and passed with -filter_complex_script. */
  filter: string;
  output: string;
  /** Expected output duration, for progress. */
  duration: number;
}

export interface EncoderChoice {
  name: 'h264_mf' | 'libx264' | 'h264_nvenc' | 'h264_amf' | 'h264_qsv';
}

const r3 = (v: number) => (Math.round(v * 1000) / 1000).toString();
const r6 = (v: number) => (Math.round(v * 1e6) / 1e6).toString();

/** Join segments that run at the same speed (fewer filter branches, same result). */
export function mergeSegments(segs: TimelineSegment[]): TimelineSegment[] {
  const out: TimelineSegment[] = [];
  for (const s of segs) {
    const p = out[out.length - 1];
    if (p && p.clipUid === s.clipUid && Math.abs(p.speed - s.speed) < 0.01 && Math.abs(p.src[1] - s.src[0]) < 1e-4 && Math.abs(p.out[1] - s.out[0]) < 1e-6) {
      p.src = [p.src[0], s.src[1]];
      p.out = [p.out[0], s.out[1]];
      p.speed = (p.src[1] - p.src[0]) / (p.out[1] - p.out[0]);
      if (s.kind !== p.kind) p.kind = p.kind === 'slow-in' || s.kind === 'slow-out' ? 'slow-in' : p.kind;
    } else out.push({ ...s, src: [...s.src] as [number, number], out: [...s.out] as [number, number] });
  }
  return out;
}

/** atempo only accepts 0.5..100 per instance, so chain it for big slow-downs. */
export function atempoChain(speed: number): string {
  const parts: string[] = [];
  let s = speed;
  while (s < 0.5) {
    parts.push('atempo=0.5');
    s /= 0.5;
  }
  while (s > 2) {
    parts.push('atempo=2');
    s /= 2;
  }
  if (Math.abs(s - 1) > 1e-4) parts.push(`atempo=${r6(s)}`);
  return parts.join(',');
}

/** Sound fed to atempo ahead of a cut so its first window has settled (seconds of source). */
export const ATEMPO_LEAD = 0.25;

/** How far ahead of its true place atempo's output runs, in seconds of source (measured; a bit more when it chains 0.5 stages). */
export function atempoBias(speed: number): number {
  return speed < 0.5 ? 0.019 : 0.014;
}

/** Crop the source to the output's shape around the clip's crop centre. */
export function cropFilter(clip: Pick<ReelClip, 'cropX' | 'cropY' | 'cropZoom' | 'cropTrack'>, out: Size, offset = 0, heroOffset = 0): string {
  const ar = out.width / out.height;
  const z = Math.max(1, clip.cropZoom || 1);
  const cx = Math.min(1, Math.max(0, clip.cropX ?? 0.5));
  const cy = Math.min(1, Math.max(0, clip.cropY ?? 0.5));
  // Width limited by the source width for wide outputs on narrower sources.
  const w = `trunc(min(iw\\,ih*${r6(ar)})/${r6(z)}/2)*2`;
  const h = `trunc(min(ih\\,iw/${r6(ar)})/${r6(z)}/2)*2`;
  let center = r6(cx);
  if (out.height >= out.width && clip.cropTrack?.length) {
    let tracked = r6(clip.cropTrack.at(-1)!.x);
    for (let i=clip.cropTrack.length-2;i>=0;i--) {
      const a=clip.cropTrack[i],b=clip.cropTrack[i+1];
      tracked=`if(lt(t+${r6(offset)},${r6(b.t)}),${r6(a.x)}+(${r6(b.x-a.x)})*clip((t+${r6(offset)}-${r6(a.t)})/${r6(b.t-a.t)},0,1),${tracked})`;
    }
    center=`clip((iw*(${tracked})-ow/2)/max(1,iw-ow),0,1)`;
  } else if (heroOffset > 0 && Math.abs(cx - 0.5) < 1e-3) {
    // Not moved by hand: frame the hero, who stands left of the crosshair.
    center = `clip((iw/2-ih*${r6(heroOffset)}-ow/2)/max(1,iw-ow),0,1)`;
  }
  return `crop=w=${w}:h=${h}:x='(iw-ow)*(${center})':y=(ih-oh)*${r6(cy)}`;
}

/**
 * Where Marvel Rivals draws its kill feed. The HUD is anchored to the right edge and scales with the
 * frame height, so the region is in units of the source HEIGHT measured from the right edge. Measured
 * on Ferris's 2580x1080 recordings: rows span x 0.80-0.99 and y 0.025-0.135 of the frame (3 row slots).
 */
export const FEED_REGION = { right: 0.036, width: 0.454, y0: 0.025, y1: 0.135 };

export function feedCropFilter(): string {
  const r = FEED_REGION;
  return `crop=w=trunc(ih*${r6(r.width)}/2)*2:h=trunc(ih*${r6(r.y1 - r.y0)}/2)*2:x=trunc((iw-ih*${r6(r.right + r.width)})/2)*2:y=trunc(ih*${r6(r.y0)}/2)*2`;
}

/**
 * The live kill-feed inset (how the reference edits do it): the game's own feed corner, exactly as the
 * game draws it, every row included, pinned top right for the whole reel. Source-height units from the
 * right edge; a little taller and wider than the rows so they sit in their own space.
 */
// y0 skips the dark strip along the very top of the game's frame.
export const INSET_REGION = { right: 0.012, width: 0.48, y0: 0.02, y1: 0.17 };

export function insetCropFilter(): string {
  const r = INSET_REGION;
  return `crop=w=trunc(ih*${r6(r.width)}/2)*2:h=trunc(ih*${r6(r.y1 - r.y0)}/2)*2:x=trunc((iw-ih*${r6(r.right + r.width)})/2)*2:y=trunc(ih*${r6(r.y0)}/2)*2`;
}

/** Size and place of the live inset: about 0.42 of the width on square, flush top right. */
export function insetBox(size: Size): { width: number; height: number; x: number; y: number } {
  const r = INSET_REGION;
  const portrait = size.height > size.width * 1.2;
  const width = Math.round((size.width * (portrait ? 0.62 : 0.42)) / 2) * 2;
  const height = Math.round((width * (r.y1 - r.y0)) / r.width / 2) * 2;
  const y = portrait ? Math.round(size.height * 0.07) : 0;
  return { width, height, x: size.width - width, y };
}

/** Size and place of the kill-feed box: flush with the top-right corner, big enough to read on a phone. */
export function feedBox(size: Size): { width: number; height: number; x: number; y: number } {
  const r = FEED_REGION;
  const portrait = size.height > size.width * 1.2;
  const width = Math.round((size.width * (portrait ? 0.8 : 0.6)) / 2) * 2;
  const height = Math.round((width * (r.y1 - r.y0)) / r.width / 2) * 2;
  // Vertical apps put their own buttons along the very top; keep the box just under them.
  const y = portrait ? Math.round(size.height * 0.07) : 0;
  return { width, height, x: size.width - width, y };
}

/**
 * Where each row's plate sits inside the feed box, in units of the box height: measured on Ferris's
 * footage, plates are 0.024 of the frame height tall (0.218 of the 0.11-high box), the first starts
 * 0.008 below the box top and rows repeat every 0.0355 of the frame height.
 */
export const FEED_ROW = { first: 0.073, pitch: 0.323, height: 0.218, margin: 0.012 };

/** How long a kill stays in the game's feed after it happens, seconds. */
export const FEED_HOLD = 4.5;

/**
 * Times (seconds, clip-local from `offset`) when the feed box shows: from just before each kill until
 * its row leaves the game's feed. Overlapping windows merge. Empty when the clip has no kills.
 */
export function feedWindows(hits: number[], offset: number, span: number): [number, number][] {
  const out: [number, number][] = [];
  for (const h of [...hits].sort((a, b) => a - b)) {
    const a = Math.max(0, h - offset - 0.15);
    const b = Math.min(span, h - offset + FEED_HOLD);
    if (b <= a) continue;
    const last = out[out.length - 1];
    if (last && a <= last[1] + 0.6) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
}

function mergeWindows(w: [number, number][]): [number, number][] {
  const out: [number, number][] = [];
  for (const [a, b] of [...w].sort((x, y) => x[0] - y[0])) {
    const last = out[out.length - 1];
    if (last && a <= last[1] + 0.6) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
}

/**
 * Your feed rows inside a stage-A span, in its local time. undefined when the clip was never scanned
 * (fall back to showing the feed around each kill); [] when it was and has none here (no box).
 */
export function ownRowWindows(rows: FeedRow[] | undefined, offset: number, span: number): FeedRow[] | undefined {
  if (!rows) return undefined;
  return rows
    .map((r) => ({ ...r, from: Math.max(0, r.from - offset), to: Math.min(span, r.to - offset) }))
    .filter((r) => r.to - r.from > 0.05 && r.slot < FEED_SLOTS)
    .slice(0, 24);
}

/** The always-on panel behind the top row: the width of a typical row, one plate tall, flush right. */
export const FEED_PANEL = { left: 0.3, opacity: 0.5 };
export function feedPanel(box: { width: number; height: number }): { x: number; y: number; w: number; h: number } {
  const x = Math.floor((box.width * FEED_PANEL.left) / 2) * 2;
  const y = Math.max(0, Math.floor(((FEED_ROW.first - FEED_ROW.margin) * box.height) / 2) * 2);
  const h = Math.ceil(((FEED_ROW.height + 2 * FEED_ROW.margin) * box.height) / 2) * 2;
  return { x, y, w: box.width - x, h };
}

/**
 * Keep the rows that are on screen when the feed last changes until the clip ends, so the feed never
 * empties mid-clip. Rows that end because newer rows push them down are left as they are.
 */
export function holdLastRows(rows: FeedRow[], span: number): Array<FeedRow & { freezeAt?: number }> {
  // A row whose end is followed within half a second by any row starting was pushed down (or replaced):
  // leave it. A row that simply stops (expired, or the clip's footage ends) is held to the end.
  // A held row shows its last good picture, frozen: the slot itself may already show scenery or
  // someone else's row by then.
  const freeze = (r: FeedRow, to: number) => ({ ...r, to, freezeAt: Math.max(r.from, r.to - 0.15) });
  // A row that arrived by sliding down shows a little late: its first frames are still mid-slide.
  const SETTLE = 0.1;
  const slidIn = new Set(rows.filter((o) => rows.some((r) => o.slot === r.slot + 1 && o.from > r.to && o.from <= r.to + 0.5)));
  return rows.map((r) => {
    // Sliding down a slot: keep it in its old slot until it has settled in the next one, so it never blinks out.
    const next = rows.find((o) => o.slot === r.slot + 1 && o.from > r.to && o.from <= r.to + 0.5);
    const own = slidIn.has(r) ? { ...r, from: Math.min(r.to, r.from + SETTLE) } : r;
    // Hand over exclusively: the old slot ends just before the settled row starts (enable is half-open).
    if (next) return freeze(own, Math.min(next.to, next.from + SETTLE) - 0.03);
    return rows.some((o) => o !== r && o.from >= r.to - 0.35 && o.from <= r.to + 0.5) ? own : freeze(own, span);
  });
}

/** geq alpha expression (0..255 over time T) that fades the feed box in and out with its windows. */
export function feedAlphaExpr(windows: [number, number][]): string {
  if (!windows.length) return '0';
  const parts = windows.map(([a, b]) => `clip(min((T-${r6(a)})/0.12,(${r6(b)}-T)/0.35),0,1)`);
  const max = parts.reduce((acc, p) => `max(${acc},${p})`);
  return `255*${max}`;
}

/**
 * Rivals draws your hero left of and below the crosshair (about 0.2 of the frame height left of centre).
 * Centre game crops this far left of the screen centre, in units of source height, so both the hero
 * and what they aim at stay in frame.
 */
export const HERO_OFFSET = { square: 0.15, portrait: 0.2 };

/** Top and bottom HUD bands removed from game footage: the clock/objective block and the HP bar. */
export const HUD_INSET = { top: 0.14, bottom: 0.89 };

export function hashOf(v: unknown): string {
  return crypto.createHash('sha1').update(JSON.stringify(v)).digest('hex').slice(0, 16);
}

interface ClipJobOpts {
  overlays?: ImageOverlay[];
  feedStyle?: 'live' | 'own';
  feedBorder?: boolean;
  audioCount?: number;
  clip: ReelClip;
  segments: TimelineSegment[];
  size: Size;
  fps: number;
  style: StyleRecipe;
  preview: boolean;
  /** Clip uid is the hero (for slow-mo gain etc. nothing changes yet, kept for cache key clarity). */
  workDir: string;
  /** The mix's game level, so a levelled-up clip still lands at TikTok loudness after it. */
  gameMix?: number;
}

/** Stage A for one clip. */
export function buildClipJob(o: ClipJobOpts): FfJob {
  const segs = mergeSegments(o.segments);
  const { clip, size, fps, style } = o;
  const key = hashOf({ v: 26, fs: o.feedStyle, fb: !!o.feedBorder, hits: clip.hits, rows: clip.feedRows, ov: (o.overlays ?? []).filter((x) => x.clipUid === o.clip.uid).map((x) => [x, safeMtime(x.image)]), source: [clip.sourceFingerprint, safeMtime(clip.videoFile)], track: clip.cropTrack, feed: clip.preserveKillFeed !== false, audioCount: o.audioCount, f: clip.videoFile, segs: segs.map((s) => [s.src, s.out, s.speed]), size, fps, crop: [clip.cropX, clip.cropY, clip.cropZoom], mic: clip.useMic && clip.hasMic, mute: !!clip.muteGame, edits: [clip.gain, clip.normalize, clip.fadeIn, clip.fadeOut, clip.normalize ? o.gameMix : 0], preview: o.preview, sm: [style.slowmo.smooth, style.slowmo.gameVolume, style.motionBlur, style.slowmo.speed] });
  const output = path.join(o.workDir, `clip-${key}.mkv`);
  const s0 = Math.max(0, Math.min(...segs.map((s) => s.src[0])) - 0.05);
  const s1 = Math.max(...segs.map((s) => s.src[1]));
  const n = segs.length;
  const scaleFlags = o.preview ? 'fast_bilinear' : 'bicubic';
  const lines: string[] = [];
  const split = `format=yuv420p,split=${n}${segs.map((_, i) => `[vi${i}]`).join('')}`;
  // Remove the objective timer and bottom ability/health HUD from the gameplay crop. The
  // feed is extracted from the unmodified source below, then follows the same segment trims
  // and retiming as the gameplay, so its kills cannot drift away from the original action.
  const cleanPortrait = size.height >= size.width && clip.preserveKillFeed !== false;
  const inset = cleanPortrait ? `crop=w=iw:h=trunc(ih*${r6(HUD_INSET.bottom - HUD_INSET.top)}/2)*2:x=0:y=trunc(ih*${r6(HUD_INSET.top)}/2)*2,` : '';
  const gameplay = `${inset}${cropFilter(clip, size, s0, cleanPortrait ? (size.height > size.width * 1.2 ? HERO_OFFSET.portrait : HERO_OFFSET.square) / (HUD_INSET.bottom - HUD_INSET.top) : 0)},scale=${size.width}:${size.height}:flags=${scaleFlags},setsar=1`;
  // Your pictures go onto the full source frame first, so their positions are the AI's face locations.
  const ov = overlayFilters({ overlays: o.overlays ?? [], clip, firstInput: 1, offset: s0, span: s1 - s0 + 0.3, fps, inLabel: 'srcRaw', outLabel: 'src' });
  if (ov.lines.length) {
    lines.push('[0:v]null[srcRaw]');
    lines.push(...ov.lines);
  }
  // No PTS-STARTPTS here or on the audio: with -ss, time 0 is the cut point on every stream. Re-zeroing each stream at its
  // own first frame / sample throws away the real gap between them (a recording's video often starts a frame after its sound,
  // and the first decoded frame after a seek is rarely exactly on the cut), and slow-mo doubles that gap.
  const src = ov.lines.length ? '[src]' : '[0:v]';
  if (size.height >= size.width && clip.preserveKillFeed !== false) {
    // The whole source kill feed, cropped as one box (rows and the darkened scenery behind them),
    // pinned to the top-right corner for the entire clip, like the reference edits.
    // Unscanned clips (no feedRows) fall back to showing the darkened feed around each kill.
    const box = feedBox(size);
    const span = s1 - s0 + 0.3;
    const rows = ownRowWindows(clip.feedRows, s0, span);
    const windows = rows ? mergeWindows(rows.map((r) => [r.from, r.to])) : feedWindows(clip.hits ?? [], s0, span);
    const border = `drawbox=x=0:y=0:w=iw:h=ih:color=black@0.55:t=${Math.max(2, Math.round(size.width / 360))}`;
    const fade = `format=rgba,geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='${feedAlphaExpr(windows)}',setsar=1[feed]`;
    if (o.feedStyle !== 'own') {
      const inset = insetBox(size);
      lines.push(`${src}split=2[gameSrc][feedSrc]`);
      const frame = o.feedBorder ? `drawbox=x=0:y=0:w=iw:h=ih:color=black@0.8:t=${Math.max(2, Math.round(size.width / 360))},` : '';
      lines.push(`[feedSrc]${insetCropFilter()},scale=${inset.width}:${inset.height}:flags=bicubic,${frame}setsar=1[feed]`);
      lines.push(`[gameSrc]${gameplay}[gamePicture]`);
      lines.push(`[gamePicture][feed]overlay=x=${inset.x}:y=${inset.y}:eval=init,${split}`);
    } else if (rows) {
      // Only your rows, cut out at their plate edges, each on its own black backing: no scenery, no
      // other players' rows. The feed stays on screen the whole reel: a dark panel where the top row
      // sits, and your latest rows held to the end of the clip instead of popping in and out.
      const held = holdLastRows(rows, span);
      lines.push(`${src}split=2[gameSrc][feedSrc]`);
      lines.push(`[feedSrc]${feedCropFilter()},scale=${box.width}:${box.height}:flags=bicubic,format=rgba,split=${held.length + 1}[fbg]${held.map((_, i) => `[fr${i}]`).join('')}`);
      let cur = 'fbase';
      const panel = feedPanel(box);
      // geq sets alpha itself: drawbox on a transparent frame colours it but leaves it see-through.
      const inPanel = `between(X,${panel.x},${panel.x + panel.w - 1})*between(Y,${panel.y},${panel.y + panel.h - 1})`;
      lines.push(`[fbg]geq=r='0':g='0':b='0':a='${Math.round(255 * FEED_PANEL.opacity)}*${inPanel}',setsar=1[${cur}]`);
      held.forEach((r, i) => {
        // Each plate's fixed place in its slot (measured), with a thin black frame so its edges are clean.
        const top = FEED_ROW.first + r.slot * FEED_ROW.pitch - FEED_ROW.margin;
        const y = Math.max(0, Math.floor((top * box.height) / 2) * 2);
        const yEnd = Math.min(box.height, Math.ceil(((top + FEED_ROW.height + 2 * FEED_ROW.margin) * box.height) / 2) * 2);
        const pad = Math.max(2, Math.round(box.height / 80) * 2);
        const x = Math.max(pad, Math.floor((r.x0 * box.width) / 2) * 2);
        const w = box.width - x;
        const h = Math.max(2, yEnd - y);
        const py = Math.max(0, y - pad / 2);
        const ph = Math.min(box.height - py, h + (y - py) + pad / 2);
        const hold = r.freezeAt !== undefined ? `trim=end=${r6(r.freezeAt)},tpad=stop_mode=clone:stop_duration=${r6(span)},` : '';
        lines.push(`[fr${i}]${hold}crop=w=${w}:h=${h}:x=${x}:y=${y},pad=w=${w + pad}:h=${ph}:x=${pad}:y=${y - py}:color=black[frc${i}]`);
        const next = `fo${i}`;
        lines.push(`[${cur}][frc${i}]overlay=x=${x - pad}:y=${py}:format=auto:enable='gte(t,${r6(r.from)})*lt(t,${r6(r.to)})',format=rgba[${next}]`);
        cur = next;
      });
      lines.push(`[${cur}]setsar=1[feed]`);
      lines.push(`[gameSrc]${gameplay}[gamePicture]`);
      lines.push(`[gamePicture][feed]overlay=x=${box.x}:y=${box.y}:eval=init,${split}`);
    } else if (!rows && windows.length) {
      lines.push(`${src}split=2[gameSrc][feedSrc]`);
      // Darken everything but the bright row text and icons, so sky and scenery don't show through.
      lines.push(`[feedSrc]${feedCropFilter()},scale=${box.width}:${box.height}:flags=bicubic,curves=all='0/0 0.6/0.035 0.8/0.55 1/1',${border},${fade}`);
      lines.push(`[gameSrc]${gameplay}[gamePicture]`);
      lines.push(`[gamePicture][feed]overlay=x=${box.x}:y=${box.y}:eval=init,${split}`);
    } else lines.push(`${src}${gameplay},${split}`);
  } else lines.push(`${src}${gameplay},${split}`);
  const useMic = clip.useMic && clip.hasMic && (o.audioCount ?? 2) > 1;
  const audioIn = (idx: number, label: string) =>
    `[0:a:${idx}]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,asplit=${n}${segs.map((_, i) => `[${label}${i}]`).join('')}`;
  lines.push(o.audioCount === 0
    ? `anullsrc=r=48000:cl=stereo,atrim=end=${r6(s1 - s0 + 0.3)},asplit=${n}${segs.map((_, i) => `[gi${i}]`).join('')}`
    : audioIn(0, 'gi'));
  if (useMic) lines.push(audioIn(1, 'mi'));

  const slowSpeedMax = 0.8;
  segs.forEach((s, i) => {
    const a = s.src[0] - s0;
    const b = s.src[1] - s0;
    const outDur = s.out[1] - s.out[0];
    const frames = Math.max(1, Math.round(outDur * fps));
    const dur = frames / fps;
    const speed = s.speed;
    if (s.kind === 'hold') {
      // Freeze the last frame; the clip's own sound stops (the song carries the beat).
      lines.push(`[vi${i}]trim=start=${r6(a)}:end=${r6(b)},setpts=PTS-STARTPTS,fps=${fps},tpad=stop_mode=clone:stop_duration=${r6(dur + 0.2)},trim=end_frame=${frames},setpts=PTS-STARTPTS[v${i}]`);
      lines.push(`[gi${i}]anullsink`);
      lines.push(`anullsrc=r=48000:cl=stereo,atrim=end=${r6(dur)},aformat=sample_fmts=fltp:channel_layouts=stereo[g${i}]`);
      if (useMic) lines.push(`[mi${i}]anullsink`);
      lines.push(`anullsrc=r=48000:cl=stereo,atrim=end=${r6(dur)},aformat=sample_fmts=fltp:channel_layouts=stereo[m${i}]`);
      return;
    }
    // Start the picture on the frame nearest the cut, not the first frame at or after it: a frame sitting exactly on the
    // cut can land a rounding error before it and be dropped, which pulls the whole picture a frame early against the sound.
    const v: string[] = [`trim=start=${r6(Math.max(0, a - 0.5 / Math.max(1, clip.fps || 30)))}:end=${r6(b)}`, 'setpts=PTS-STARTPTS'];
    if (style.motionBlur.on && speed >= style.motionBlur.minSpeed && !o.preview) {
      const k = Math.max(2, Math.min(5, Math.round(speed)));
      v.push(`tmix=frames=${k}`);
    }
    v.push(`setpts=PTS/${r6(speed)}`);
    if (speed < slowSpeedMax && !o.preview) {
      if (style.slowmo.smooth === 'motion') v.push(`minterpolate=fps=${fps}:mi_mode=mci:mc_mode=aobmc:me_mode=bidir:vsbmc=1`);
      else if (style.slowmo.smooth === 'blend') v.push(`framerate=fps=${fps}:interp_start=0:interp_end=255:scene=100`);
    }
    v.push(`fps=${fps}`, `tpad=stop_mode=clone:stop_duration=${r3(Math.max(0.2, 3 / fps))}`, `trim=end_frame=${frames}`, 'setpts=PTS-STARTPTS');
    lines.push(`[vi${i}]${v.join(',')}[v${i}]`);

    const slow = speed < slowSpeedMax;
    const gGain = clip.muteGame ? 0 : (slow ? style.slowmo.gameVolume : 1) * (clip.gain ?? 1);
    const aChain = (src: string, gain: number) => {
      const stretch = atempoChain(speed);
      // atempo (WSOLA) runs a fixed ~15-20 ms of SOURCE time ahead of where it should be, so at half speed the sound lands a
      // frame early and at 0.3x three. Feed it a little sound from before the cut to settle, then drop the lead-in less
      // the measured bias; the picture is cut exactly, so this puts the sound back on it.
      const lead = stretch ? Math.min(ATEMPO_LEAD, a) : 0;
      const parts = [`atrim=start=${r6(a - lead)}:end=${r6(b)}`, 'asetpts=PTS-STARTPTS'];
      if (stretch) {
        if (lead < ATEMPO_LEAD) parts.push(`adelay=${r3((ATEMPO_LEAD - lead) * 1000)}:all=1`);
        parts.push(stretch, `atrim=start=${r6((ATEMPO_LEAD - atempoBias(speed)) / speed)}`, 'asetpts=PTS-STARTPTS');
      }
      if (Math.abs(gain - 1) > 1e-3) parts.push(`volume=${r3(gain)}`);
      parts.push(`apad=whole_dur=${r6(dur)}`, `atrim=end=${r6(dur)}`, 'asetpts=PTS-STARTPTS');
      return `[${src}${i}]${parts.join(',')}`;
    };
    lines.push(`${aChain('gi', gGain)}[g${i}]`);
    if (useMic) lines.push(`${aChain('mi', slow ? 0.6 : 1)}[m${i}]`);
    else lines.push(`anullsrc=r=48000:cl=stereo,atrim=end=${r6(dur)},aformat=sample_fmts=fltp:channel_layouts=stereo[m${i}]`);
  });
  const total = segs.reduce((s, x) => s + Math.max(1, Math.round((x.out[1] - x.out[0]) * fps)) / fps, 0);
  // Hand edits on the whole clip: level its sound up, fade it in from / out to black.
  const post = clipPostFilters(clip, total, o.gameMix);
  lines.push(`${segs.map((_, i) => `[v${i}][g${i}][m${i}]`).join('')}concat=n=${n}:v=1:a=2${post.v || post.a ? '[vc][gc][ma]' : '[v][ga][ma]'}`);
  if (post.v || post.a) {
    lines.push(`[vc]${post.v || 'null'}[v]`);
    lines.push(`[gc]${post.a || 'anull'}[ga]`);
  }

  const args = [
    '-ss', r6(s0), '-t', r6(s1 - s0 + 0.3), '-i', clip.videoFile,
    ...ov.inputs.flat(),
    '-map', '[v]', '-map', '[ga]', '-map', '[ma]',
    ...intermediateCodec(o.preview, fps),
    output,
  ];
  return { args, filter: lines.join(';\n'), output, duration: total };
}

/** Filters for a clip's hand edits after its pieces are joined: loudness, fades. Empty strings when there are none. */
export function clipPostFilters(clip: Pick<ReelClip, 'normalize' | 'fadeIn' | 'fadeOut'>, total: number, gameMix = 1): { v: string; a: string } {
  const v: string[] = [];
  const a: string[] = [];
  if (clip.normalize) {
    a.push('loudnorm=I=-14:TP=-1.5:LRA=11', 'aresample=48000', 'aformat=sample_fmts=fltp:channel_layouts=stereo');
    // The reel turns all game sound down by the mix's game level; undo that here so the line still hits -14 LUFS.
    const back = Math.min(3, 1 / Math.max(0.05, gameMix));
    if (Math.abs(back - 1) > 1e-3) a.push(`volume=${r3(back)}`);
  }
  const fi = Math.min(clip.fadeIn ?? 0, total / 2);
  const fo = Math.min(clip.fadeOut ?? 0, total / 2);
  if (fi > 0.01) {
    v.push(`fade=t=in:st=0:d=${r3(fi)}`);
    a.push(`afade=t=in:st=0:d=${r3(fi)}`);
  }
  if (fo > 0.01) {
    v.push(`fade=t=out:st=${r3(total - fo)}:d=${r3(fo)}`);
    a.push(`afade=t=out:st=${r3(total - fo)}:d=${r3(fo)}`);
  }
  return { v: v.join(','), a: a.join(',') };
}

export const SOFTWARE_ENCODER = process.platform === 'win32' ? 'h264_mf' : 'libx264';

function intermediateCodec(preview: boolean, fps: number): string[] {
  if (SOFTWARE_ENCODER === 'h264_mf') return ['-c:v', 'h264_mf', '-hw_encoding', '0', '-b:v', preview ? '8M' : '40M', '-g', String(fps), '-pix_fmt', 'nv12', '-c:a', 'pcm_s16le', '-ar', '48000'];
  return ['-c:v', 'libx264', '-preset', preview ? 'ultrafast' : 'veryfast', '-crf', preview ? '23' : '12', '-g', String(fps), '-pix_fmt', 'yuv420p', '-c:a', 'pcm_s16le', '-ar', '48000'];
}

/** Where the picture sits on a band-layout hook card, as fractions of the frame height. */
export function introBand(size: Size): { center: number; height: number } {
  return size.height >= size.width ? { center: 0.4, height: 0.4 } : { center: 0.4, height: 0.6 };
}

/**
 * Stage A for the intro card: a still image held for the intro's length.
 * band: the picture in a strip across the middle, over a blurred, darker copy of itself (the reference look).
 * full: the picture fills the frame (blurred when it's just the first frame of the first clip).
 */
export function buildIntroJob(o: { image: string; blurred: boolean; seconds: number; size: Size; fps: number; preview: boolean; workDir: string; layout?: 'band' | 'full' }): FfJob {
  const frames = Math.max(1, Math.round(o.seconds * o.fps));
  const dur = frames / o.fps;
  const layout = o.layout ?? 'band';
  const key = hashOf({ v: 3, img: o.image, mt: safeMtime(o.image), frames, size: o.size, fps: o.fps, blurred: o.blurred, preview: o.preview, layout });
  const output = path.join(o.workDir, `intro-${key}.mkv`);
  const { width: W, height: H } = o.size;
  const cover = `scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},setsar=1`;
  const tail = `format=yuv420p,fps=${o.fps},trim=end_frame=${frames},setpts=PTS-STARTPTS[v]`;
  let video: string;
  if (layout === 'band') {
    const band = introBand(o.size);
    const bw = Math.round((W * 0.96) / 2) * 2;
    const bh = Math.round((H * band.height) / 2) * 2;
    video = [
      `[0:v]split=2[bgsrc][fgsrc]`,
      `[bgsrc]${cover},gblur=sigma=${Math.max(8, Math.round(W / 40))},hue=b=-1.6:s=0.85[bg]`,
      `[fgsrc]scale=${bw}:${bh}:force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1[fg]`,
      `[bg][fg]overlay=x=(W-w)/2:y=${Math.round(H * band.center)}-h/2,${tail}`,
    ].join(';\n');
  } else {
    const look = o.blurred ? ',gblur=sigma=24,hue=b=-1.2:s=0.8' : '';
    video = `[0:v]${cover}${look},${tail}`;
  }
  const filter = [video, `anullsrc=r=48000:cl=stereo,atrim=end=${r6(dur)},aformat=sample_fmts=fltp:channel_layouts=stereo,asplit=2[ga][ma]`].join(';\n');
  const args = ['-loop', '1', '-framerate', String(o.fps), '-t', r6(dur + 0.2), '-i', o.image, '-map', '[v]', '-map', '[ga]', '-map', '[ma]', ...intermediateCodec(o.preview, o.fps), output];
  return { args, filter, output, duration: dur };
}

function safeMtime(f: string): number {
  try {
    return fs.statSync(f).mtimeMs;
  } catch {
    return 0;
  }
}

// ---------- stage B: effects keyed to output time ----------

interface Pulse {
  t: number;
  amount: number;
  attack: number;
  release: number;
}

/** Sum of attack/decay envelopes, as an ffmpeg expression in variable `T`. */
export function envelopeExpr(pulses: Pulse[], T: string): string {
  if (!pulses.length) return '0';
  return pulses
    .map((p) => {
      const a = p.t - p.attack;
      const e = p.t + p.release * 4;
      return `between(${T},${r3(a)},${r3(e)})*${r3(p.amount)}*if(lt(${T},${r3(p.t)}),(${T}-${r3(a)})/${r6(Math.max(1e-3, p.attack))},exp((${r3(p.t)}-${T})/${r6(p.release)}))`;
    })
    .join('+');
}

/** Short decaying window (1 at t, 0 after duration), squared falloff. */
function decayExpr(times: number[], dur: number, T: string, amount = 1): string {
  if (!times.length) return '0';
  return times.map((t) => `between(${T},${r3(t)},${r3(t + dur)})*${r3(amount)}*pow(1-(${T}-${r3(t)})/${r6(dur)},2)`).join('+');
}

function windowsExpr(windows: Array<[number, number]>, T = 't'): string {
  return windows.map(([a, b]) => `between(${T},${r3(a)},${r3(b)})`).join('+') || '0';
}

export interface AssembleOpts {
  inputs: string[];
  timeline: Timeline;
  style: StyleRecipe;
  mix: Mix;
  format: ExportFormat;
  size: Size;
  fps: number;
  music: { file: string; start: number } | null;
  anyMic: boolean;
  preview: boolean;
  encoder: EncoderChoice;
  output: string;
  /** Also write the reel's audio without music, for a no-music copy. */
  noMusicAudio?: string;
  /** Music level per stretch of the reel (a quiet bed under a hook) and audio jumps (the song drops out). */
  musicEnv?: MusicEnvelope;
  /** Seconds of fade at the very end (the ending's fade). Overrides the style's fade-out. */
  endFade?: number;
  workDir: string;
  fontFile?: string;
  intro?: IntroCard | null;
  outro?: OutroText | null;
}

export interface MusicEnvelope {
  /** Output seconds where the music plays at `level` (0..1) instead of full, rising back to full over `rise` seconds after `to`. */
  levels: Array<{ from: number; to: number; level: number; rise?: number }>;
  cuts: Array<{ at: number; length: number }>;
}

/** volume= expression (over output time t) for the music: quiet beds and drop-outs, '' when the music plays full throughout. */
export function musicEnvelopeExpr(env: MusicEnvelope | undefined): string {
  if (!env) return '';
  const f: string[] = [];
  for (const l of env.levels) {
    if (l.to - l.from < 0.01 || l.level >= 0.999) continue;
    const rise = Math.max(0.01, l.rise ?? 0.08);
    const lv = r3(l.level);
    f.push(`if(between(t,${r3(l.from)},${r3(l.to)}),${lv},if(between(t,${r3(l.to)},${r3(l.to + rise)}),${lv}+(1-${lv})*(t-${r3(l.to)})/${r3(rise)},1))`);
  }
  for (const c of env.cuts) {
    if (c.length < 0.02) continue;
    // 15 ms edges so the jump doesn't click.
    const a = c.at;
    const b = c.at + c.length;
    f.push(`if(between(t,${r3(a)},${r3(b)}),max(0,max(${r3(a + 0.015)}-t,t-${r3(b - 0.015)})/0.015),1)`);
  }
  return f.join('*');
}

/** The envelope for a planned reel: each clip's music level over its span, plus the project's audio jumps. */
export function musicEnvelopeFor(tl: Timeline, clips: Array<Pick<ReelClip, 'uid' | 'musicLevel'>>, cuts: Array<{ at: number; length: number }> = []): MusicEnvelope {
  const levels: MusicEnvelope['levels'] = [];
  for (const c of tl.clips) {
    const level = clips.find((x) => x.uid === c.uid)?.musicLevel;
    if (level === undefined || level >= 0.999) continue;
    const prev = levels[levels.length - 1];
    // Neighbouring quiet clips share one bed.
    if (prev && Math.abs(prev.to - c.out[0]) < 1e-3 && Math.abs(prev.level - level) < 1e-3) prev.to = c.out[1];
    else levels.push({ from: c.out[0], to: c.out[1], level });
  }
  return { levels, cuts: cuts.filter((c) => c.at < tl.duration) };
}

export function beatPulses(tl: Timeline, which: 'none' | 'downbeats' | 'all'): number[] {
  if (which === 'none') return [];
  const list = which === 'all' ? tl.beats : tl.downbeats;
  // Skip pulses that sit on a kill: the kill punch already covers them.
  return list.filter((b) => tl.kills.every((k) => Math.abs(k - b) > 0.08) && b >= tl.introEnd);
}

/** Video effects chain for stage B (exported for tests). */
export function effectsChain(o: Pick<AssembleOpts, 'timeline' | 'style' | 'size' | 'fps' | 'preview'>): string[] {
  const { timeline: tl, style: st, size, fps } = o;
  const T = 'T';
  const chain: string[] = [];

  // Afterimage trails over slow-mo (or over the whole reel).
  if (st.echo.on && !o.preview) {
    const wins = st.echo.onSlowmo
      ? tl.segments.filter((s) => s.speed < 0.8 && s.kind !== 'intro').map((s) => [s.out[0], s.out[1]] as [number, number])
      : [[tl.introEnd, tl.duration] as [number, number]];
    if (wins.length) {
      const k = 6;
      const w = Array.from({ length: k }, (_, i) => r3(Math.pow(1 - st.echo.strength * 0.85, i))).join(' ');
      chain.push(`tmix=frames=${k}:weights='${w}':enable='${windowsExpr(wins)}'`);
    }
  }

  // Zoom punches and shake through LGPL zoompan.
  const zoomPulses: Pulse[] = [];
  if (st.zoom.on) {
    for (const k of tl.kills) zoomPulses.push({ t: k, amount: st.zoom.amount - 1, attack: st.zoom.attack, release: st.zoom.release });
    for (const b of beatPulses(tl, st.zoom.onBeats)) zoomPulses.push({ t: b, amount: st.zoom.beatAmount - 1, attack: 0.02, release: 0.12 });
  }
  if (st.transition === 'whip') for (const c of tl.cuts) zoomPulses.push({ t: c, amount: 0.12, attack: 0.08, release: 0.1 });
  const shakeTimes: Array<{ t: number; amount: number; dur: number }> = [];
  if (st.shake.on) {
    for (const k of tl.kills) shakeTimes.push({ t: k, amount: st.shake.amount, dur: st.shake.duration });
    for (const b of beatPulses(tl, st.shake.onBeats)) shakeTimes.push({ t: b, amount: st.shake.beatAmount, dur: 0.15 });
  }
  if (st.transition === 'whip') for (const c of tl.cuts) shakeTimes.push({ t: c - 0.06, amount: 0.01, dur: 0.18 });
  if (zoomPulses.length || shakeTimes.length) {
    const shakeEnv = shakeTimes.length
      ? shakeTimes.map((s) => `between(${T},${r3(s.t)},${r3(s.t + s.dur)})*${r6(s.amount)}*pow(1-(${T}-${r3(s.t)})/${r6(s.dur)},2)`).join('+')
      : '0';
    const f = st.shake.frequency;
    // st(0)=zoom, st(1)=dx, st(2)=dy. Zoom grows with the shake so the frame edge never shows.
    const pre =
      `st(3,${shakeEnv});` +
      `st(0,1+${envelopeExpr(zoomPulses, T)}+2.2*ld(3));` +
      `st(1,ld(3)*W*(sin(${r3(2 * Math.PI * f)}*${T})+0.6*sin(${r3(2 * Math.PI * f * 1.73)}*${T}+1.3))/1.6);` +
      `st(2,ld(3)*H*0.6*(sin(${r3(2 * Math.PI * f * 1.31)}*${T}+2.1)+0.6*sin(${r3(2 * Math.PI * f * 2.07)}*${T}+0.4))/1.6);`;
    // zoompan evaluates the transform once per frame, avoiding expensive per-pixel expressions.
    const framePre = pre.replace(/\bT\b/g, 'in_time').replace(/\bW\b/g, 'iw').replace(/\bH\b/g, 'ih');
    chain.push(`zoompan=z='${framePre}ld(0)':x='${framePre}iw/2-iw/(2*ld(0))+ld(1)':y='${framePre}ih/2-ih/(2*ld(0))+ld(2)':d=1:s=${size.width}x${size.height}:fps=${fps}`);
  }

  // Colour grade, flashes and dips through LGPL lut and hue.
  const flashTimes: number[] = [];
  if (st.flash.on) {
    if (st.flash.onKills) flashTimes.push(...tl.kills);
    if (st.flash.onDrop && tl.drop !== undefined) flashTimes.push(tl.drop);
    if (st.flash.onCuts) flashTimes.push(...tl.cuts);
  }
  if (st.transition === 'flash') for (const c of tl.cuts) if (!flashTimes.some((t) => Math.abs(t - c) < 0.05)) flashTimes.push(c);
  const flash = decayExpr([...new Set(flashTimes.map((t) => Math.round(t * 1000) / 1000))].sort((a, b) => a - b), st.flash.duration, 't', st.flash.on ? st.flash.strength : 0.45);
  const dips = st.transition === 'dip' ? tl.cuts.map((c) => `between(t,${r3(c - 0.18)},${r3(c + 0.18)})*(1-abs(t-${r3(c)})/0.18)`).join('+') || '0' : '0';
  const g = st.grade;
  const needEq = flash !== '0' || dips !== '0' || g.contrast !== 1 || g.saturation !== 1 || g.brightness !== 0 || g.gamma !== 1;
  if (needEq) {
    const bright = `${r3(g.brightness)}+(${flash})-0.85*(${dips})`;
    const sat = `${r3(g.saturation)}*(1-0.5*min(1,${flash}))*(1-0.8*min(1,${dips}))`;
    const luma = `255*pow(clip((val/255-0.5)*${r3(g.contrast)}+0.5,0,1),${r6(1 / g.gamma)})`;
    chain.push(`lut=y='${luma}',hue=b='10*(${bright})':s='${sat}'`);
  }

  // Colour split on kills (chroma shift works in YUV, so it's cheap).
  if (st.rgbSplit.on && tl.kills.length) {
    const px = Math.max(1, Math.round((st.rgbSplit.amount * size.width) / 1080 / 2));
    chain.push(`chromashift=cbh=${-px}:crh=${px}:cbv=${Math.round(px / 2)}:crv=${-Math.round(px / 2)}:enable='${windowsExpr(tl.kills.map((k) => [k - 0.02, k + st.rgbSplit.duration] as [number, number]))}'`);
  }
  if (g.vignette > 0) chain.push(`vignette=angle=${r3(0.15 + g.vignette * 0.75)}`);
  if (g.sharpen > 0 && !o.preview) chain.push(`unsharp=5:5:${r3(g.sharpen)}:5:5:0`);
  return chain;
}

/** What caption fonts here cannot draw (colour emoji, joiners, invisible controls) would print as empty boxes; drop it. */
export function cleanCaption(text: string): string {
  return text
    .normalize('NFC')
    .replace(/[\p{Extended_Pictographic}\p{Emoji_Presentation}\p{Regional_Indicator}\u{FE0E}\u{FE0F}\u{20E3}\u{1F3FB}-\u{1F3FF}\u{E0020}-\u{E007F}]/gu, (m) => (/^[\u00A9\u00AE\u2122]$/.test(m) ? m : ''))
    .replace(/[\u0000-\u0009\u000B-\u001F\u007F-\u009F\u200B-\u200F\u2028-\u202E\u2060-\u2064\uFEFF]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Width of one character in em, for a bold sans (DejaVu Bold, the widest of the fonts used); deliberately on the wide side. */
export function glyphEm(ch: string): number {
  if (ch === ' ') return 0.36;
  if (/[iIjl.,:;!'|]/.test(ch)) return 0.4;
  if (/[fr\-()\[\]"`]/.test(ch)) return 0.5;
  if (/[mM%@]/.test(ch)) return 1.1;
  if (/[wW]/.test(ch)) return 1.1;
  if (/[\u1100-\u115F\u2E80-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE6F\uFF00-\uFF60\uFFE0-\uFFE6]/.test(ch)) return 1.1;
  if (/[A-Z]/.test(ch)) return 0.82;
  return 0.72;
}

export const textEm = (s: string): number => [...s].reduce((w, ch) => w + glyphEm(ch), 0);

/**
 * Wrap a caption into lines no wider than `max` (measured by `measure`, default one unit per character).
 * A word wider than a whole line is broken, and no words are dropped: callers shrink the text if there are too many lines.
 */
export function wrapText(text: string, max: number, measure: (s: string) => number = (s) => [...s].length): string[] {
  const words = text.replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
  const lines: string[] = [];
  let cur = '';
  const push = (word: string) => {
    // Break a too-long word into pieces that each fit a line.
    let rest = [...word];
    while (rest.length && measure(rest.join('')) > max) {
      let n = rest.length - 1;
      while (n > 1 && measure(rest.slice(0, n).join('')) > max) n--;
      lines.push(rest.slice(0, n).join(''));
      rest = rest.slice(n);
    }
    cur = rest.join('');
  };
  for (const w of words) {
    if (!cur) push(w);
    else if (measure(cur + ' ' + w) <= max) cur += ' ' + w;
    else {
      lines.push(cur);
      cur = '';
      push(w);
    }
  }
  if (cur) lines.push(cur);
  return lines;
}

/** Height of one drawn line as a multiple of the font size: the font's line height plus the line spacing. */
const LINE_BOX = 1.3;

/** When each hook line shows: the intro split evenly, each line on until the next starts. */
export function hookTimes(lines: number, introEnd: number): Array<[number, number]> {
  if (lines <= 0 || introEnd <= 0) return [];
  const step = introEnd / lines;
  const r = (x: number) => Math.round(x * 1000) / 1000;
  return Array.from({ length: lines }, (_, i) => [r(i * step), r(i === lines - 1 ? introEnd : (i + 1) * step)] as [number, number]);
}

// drawtext uses one face per overlay. Kana and Hangul disambiguate shared Han characters.
const japanese = ['YuGothB.ttc', 'meiryob.ttc', 'YuGothM.ttc', 'meiryo.ttc', 'msgothic.ttc'];
const korean = ['malgunbd.ttf', 'malgun.ttf', 'gulim.ttc', 'batang.ttc'];
const chinese = ['msyhbd.ttc', 'msyh.ttc', 'msjhbd.ttc', 'msjh.ttc', 'simsun.ttc', 'mingliu.ttc'];

function captionFontSelector(workDir: string, fallback: string, fontDir: string) {
  const staged = new Map<string, string | undefined>();
  return (text: string) => {
    const candidates = /\p{Script=Hangul}/u.test(text) ? korean
      : /[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text) ? japanese
      : /[\p{Script=Han}\p{Script=Bopomofo}]/u.test(text) ? [...chinese, ...japanese, ...korean]
      : [];
    for (const name of candidates) {
      if (!staged.has(name)) {
        const local = 'caption-' + name;
        try {
          fs.copyFileSync(path.join(fontDir, name), path.join(workDir, local));
          staged.set(name, local);
        } catch {
          // Windows language fonts are optional and may be unavailable to this process.
          staged.set(name, undefined);
        }
      }
      const font = staged.get(name);
      if (font) return font;
    }
    return fallback;
  };
}

/** drawtext filters for captions, the hook lines and the end text. Text goes through files (expansion off), so nothing needs escaping. */
export function textFilters(o: Pick<AssembleOpts, 'timeline' | 'style' | 'format' | 'size' | 'workDir' | 'fontFile' | 'intro' | 'outro'>, fontDir = path.join(process.env.WINDIR ?? 'C:\\Windows', 'Fonts')): string[] {
  if (!o.fontFile) return [];
  const { size, format, style } = o;
  const out: string[] = [];
  const selectFont = captionFontSelector(o.workDir, path.basename(o.fontFile), fontDir);
  const safeW = size.width * (1 - format.safe.left - format.safe.right);
  // Sized from the short side, so 16:9 exports get the same text size as 9:16 ones instead of nearly double.
  const fontSize = Math.round(style.captions.size * Math.min(size.width, size.height));
  const safeLeft = Math.round(size.width * format.safe.left);
  const safeRight = Math.round(size.width * (1 - format.safe.right));
  const yFor = (pos: 'top' | 'middle' | 'bottom' | number, lines: number, fs2: number) => {
    const block = lines * fs2 * LINE_BOX;
    if (typeof pos === 'number') return Math.round(pos);
    if (pos === 'top') return Math.round(size.height * (format.safe.top + 0.06));
    if (pos === 'middle') return Math.round((size.height - block) / 2);
    return Math.round(size.height * (1 - format.safe.bottom - 0.05) - block);
  };
  const xCenter = Math.round(size.width * format.safe.left + safeW / 2);
  let n = 0;
  const add = (text: string, start: number, end: number, pos: 'top' | 'middle' | 'bottom' | number, opts: { scale?: number; upper?: boolean; fade?: number; maxHeight?: number } = {}) => {
    let scale = opts.scale ?? 1;
    const upper = opts.upper ?? style.captions.uppercase;
    const t = cleanCaption(upper ? text.toUpperCase() : text);
    if (!t) return;
    const font = selectFont(t);
    const wrap = (sc: number) => wrapText(t, (safeW * 0.96) / (fontSize * sc), textEm);
    let lines = wrap(scale);
    // Shrink until it is at most three lines and fits the space it has (e.g. under the hook picture on a landscape export).
    for (let i = 0; i < 14 && (lines.length > 3 || (opts.maxHeight && lines.length * fontSize * scale * LINE_BOX > opts.maxHeight)); i++) {
      scale *= 0.88;
      lines = wrap(scale);
    }
    if (lines.length > 3) lines = [...lines.slice(0, 2), lines.slice(2).join(' ').replace(/.{0,2}$/, '…')];
    const fs2 = Math.round(fontSize * scale);
    const file = `cap${n++}.txt`;
    fs.writeFileSync(path.join(o.workDir, file), lines.join('\n'), 'utf8');
    const y = yFor(pos, lines.length, fs2);
    const fade = opts.fade ?? 0.08;
    out.push(
      `drawtext=fontfile=${font}:textfile=${file}:expansion=none:text_align=C:fontsize=${fs2}:line_spacing=${Math.round(fs2 * 0.15)}:fontcolor=white:borderw=${Math.max(2, Math.round(fs2 * 0.09))}:bordercolor=black@0.9:shadowx=0:shadowy=${Math.round(fs2 * 0.06)}:shadowcolor=black@0.5:x=max(${safeLeft}\\,min(${safeRight}-text_w\\,${xCenter}-text_w/2)):y=${y}:alpha='min(1,(t-${r3(start)})/${fade})':enable='between(t,${r3(start)},${r3(end)})'`,
    );
  };
  if (o.intro?.text && o.timeline.introEnd > 0) {
    // Hook lines play one after another, fading in like the reference edits.
    const lines = o.intro.text.split('\n').map((l) => l.trim()).filter(Boolean);
    const band = (o.intro.layout ?? 'band') === 'band';
    const times = hookTimes(lines.length, o.timeline.introEnd);
    const b = introBand(size);
    const under = size.height * (b.center + b.height / 2) + size.height * 0.03;
    const room = size.height * (1 - format.safe.bottom) - under;
    lines.forEach((line, i) => add(line, times[i][0], times[i][1], band ? under : 'middle', { scale: 1.2, upper: band ? true : undefined, fade: 0.25, maxHeight: band ? Math.max(room, size.height * 0.08) : undefined }));
  }
  for (const c of o.timeline.captions) add(c.text, c.start, c.end, style.captions.position);
  if (o.outro?.text) {
    const start = Math.max(o.timeline.introEnd, o.timeline.duration - o.outro.seconds);
    add(o.outro.text, start, o.timeline.duration, 'top', { scale: 1.3, upper: true, fade: 0.3 });
  }
  return out;
}

/** One thump per kill: a fast pitch drop with an exponential decay. */
export function impactExpr(kills: number[]): string {
  if (!kills.length) return '0';
  return kills
    .map((k) => {
      const d = `(t-${r3(k)})`;
      return `between(t,${r3(k)},${r3(k + 0.6)})*sin(2*PI*(45*${d}+7.2*(1-exp(-25*${d}))))*exp(-7*${d})`;
    })
    .join('+');
}

export function videoEncoderArgs(enc: EncoderChoice, format: ExportFormat, fps: number, preview: boolean): string[] {
  if (enc.name === 'h264_mf' || (preview && SOFTWARE_ENCODER === 'h264_mf')) return ['-c:v', 'h264_mf', '-hw_encoding', '0', '-b:v', `${preview ? 6000 : Math.round(format.maxrateKbps * 0.7)}k`, '-g', String(fps * 2), '-pix_fmt', 'nv12'];
  if (preview) return ['-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '26', '-pix_fmt', 'yuv420p'];
  const max = `${format.maxrateKbps}k`;
  const buf = `${format.maxrateKbps * 2}k`;
  const gop = ['-g', String(fps * 2)];
  switch (enc.name) {
    case 'h264_nvenc':
      return ['-c:v', 'h264_nvenc', '-preset', 'p6', '-tune', 'hq', '-rc', 'vbr', '-cq', String(format.crf + 2), '-b:v', '0', '-maxrate', max, '-bufsize', buf, '-profile:v', 'high', '-pix_fmt', 'yuv420p', ...gop];
    case 'h264_amf':
      return ['-c:v', 'h264_amf', '-quality', 'quality', '-rc', 'vbr_peak', '-b:v', `${Math.round(format.maxrateKbps * 0.7)}k`, '-maxrate', max, '-profile:v', 'high', '-pix_fmt', 'yuv420p', ...gop];
    case 'h264_qsv':
      return ['-c:v', 'h264_qsv', '-preset', 'slow', '-global_quality', String(format.crf + 3), '-maxrate', max, '-bufsize', buf, '-profile:v', 'high', '-pix_fmt', 'nv12', ...gop];
    default: {
      const level = format.width * format.height > 2073600 ? '5.1' : '4.2';
      return ['-c:v', 'libx264', '-preset', 'slow', '-crf', String(format.crf), '-maxrate', max, '-bufsize', buf, '-profile:v', 'high', '-level:v', level, '-pix_fmt', 'yuv420p', ...gop, '-bf', '2'];
    }
  }
}

/** Stage B: join intermediates, add effects, mix audio, encode. */
export function buildAssembleJob(o: AssembleOpts): FfJob & { concatList: string } {
  const tl = o.timeline;
  const dur = tl.duration;
  const concatList = path.join(o.workDir, `concat-${hashOf(o.inputs)}.txt`);
  const listBody = o.inputs.map((f) => `file '${f.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`).join('\n') + '\n';
  fs.writeFileSync(concatList, listBody, 'utf8');

  const lines: string[] = [];
  const vchain = [...effectsChain(o), ...textFilters(o)];
  // Never fade over the final elimination before the viewer has had time to see it.
  const lastKill=tl.kills.at(-1);
  const fo = o.endFade !== undefined ? Math.min(o.endFade, dur / 2) : Math.min(o.style.fadeOut, dur / 3, lastKill===undefined ? dur : Math.max(0,dur-lastKill-.5));
  if (fo > 0.01) vchain.push(`fade=t=out:st=${r3(dur - fo)}:d=${r3(fo)}`);
  vchain.push('format=yuv420p');
  lines.push(`[0:v]${vchain.join(',')}[vout]`);

  // ---- audio ----
  const mix = o.mix;
  lines.push(`[0:a:0]volume=${r3(mix.game)}[game]`);
  const micActive = o.anyMic && mix.mic > 0;
  const duck = micActive && mix.duck && !!o.music;
  if (micActive) lines.push(`[0:a:1]volume=${r3(mix.mic)}${duck ? ',asplit=2[mic][mickey]' : '[mic]'}`);
  const parts = ['[game]'];
  if (micActive) parts.push('[mic]');
  if (o.style.impactSound > 0 && tl.kills.length) {
    lines.push(`aevalsrc=exprs='${impactExpr(tl.kills)}':s=48000:d=${r3(dur)},aformat=sample_fmts=fltp:channel_layouts=stereo,volume=${r3(o.style.impactSound * 0.9)}[imp]`);
    parts.push('[imp]');
  }
  const noMusicParts = [...parts];
  if (o.music) {
    const mfo = Math.max(0.3, fo);
    const env = musicEnvelopeExpr(o.musicEnv);
    lines.push(`[1:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,volume=${r3(mix.music)},${env ? `volume='${env}':eval=frame,` : ''}afade=t=in:d=0.02,afade=t=out:st=${r3(Math.max(0, dur - mfo))}:d=${r3(mfo)},apad,atrim=end=${r3(dur)}${duck ? '[mus]' : '[music]'}`);
    if (duck) lines.push('[mus][mickey]sidechaincompress=threshold=0.03:ratio=6:attack=20:release=400:makeup=1[music]');
    parts.push('[music]');
  }
  const finishAudio = (inputs: string[], label: string) => {
    // Some FFmpeg versions normalize digital silence to non-finite samples.
    // Replace only those samples, and explicitly retain the stereo layout for AAC.
    if (inputs.length === 1) return `${inputs[0]}alimiter=limit=0.84:level=false,aeval=exprs='if(isnan(val(0))+isinf(val(0)),0,val(0))|if(isnan(val(1))+isinf(val(1)),0,val(1))':c=stereo,aresample=48000,aformat=channel_layouts=stereo,afade=t=out:st=${r3(Math.max(0, dur - Math.max(0.2, fo)))}:d=${r3(Math.max(0.2, fo))}[${label}]`;
    return `${inputs.join('')}amix=inputs=${inputs.length}:normalize=0:duration=first,alimiter=limit=0.84:level=false,aeval=exprs='if(isnan(val(0))+isinf(val(0)),0,val(0))|if(isnan(val(1))+isinf(val(1)),0,val(1))':c=stereo,aresample=48000,aformat=channel_layouts=stereo,afade=t=out:st=${r3(Math.max(0, dur - Math.max(0.2, fo)))}:d=${r3(Math.max(0.2, fo))}[${label}]`;
  };
  if (o.noMusicAudio && o.music) {
    // Split every source used by both mixes.
    const split = (lbl: string) => {
      const name = lbl.slice(1, -1);
      lines.push(`${lbl}asplit=2[${name}A][${name}B]`);
      return [`[${name}A]`, `[${name}B]`];
    };
    const a: string[] = [];
    const b: string[] = [];
    for (const p of noMusicParts) {
      const [x, y] = split(p);
      a.push(x);
      b.push(y);
    }
    lines.push(finishAudio([...a, '[music]'], 'aout'));
    lines.push(finishAudio(b, 'anomusic'));
  } else lines.push(finishAudio(parts, 'aout'));

  const args = [
    '-f', 'concat', '-safe', '0', '-i', concatList,
    ...(o.music ? ['-ss', r6(o.music.start), '-t', r6(dur + 1), '-i', o.music.file] : []),
    '-map', '[vout]', '-map', '[aout]',
    ...videoEncoderArgs(o.encoder, o.format, o.fps, o.preview),
    '-r', String(o.fps),
    '-c:a', 'aac', '-b:a', o.preview ? '128k' : `${o.format.audioKbps}k`, '-ar', '48000',
    '-t', r6(dur), '-movflags', '+faststart',
    o.output,
  ];
  if (o.noMusicAudio && o.music) args.push('-map', '[anomusic]', '-c:a', 'aac', '-b:a', `${o.format.audioKbps}k`, '-ar', '48000', '-t', r6(dur), o.noMusicAudio);
  return { args, filter: lines.join(';\n'), output: o.output, duration: dur, concatList };
}
