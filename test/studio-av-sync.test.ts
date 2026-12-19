// A/V sync through slow-mo: a synthetic clip carries a 1-frame white flash and a short 1 kHz beep at the
// same instant every half second. After Stage A cuts it into plain / half-speed / plain pieces, every
// flash must still sit within one frame of its beep, especially at the segment ends.
// Needs ffmpeg and ffprobe (on PATH, or FFMPEG / FFPROBE). On CI a missing ffmpeg fails instead of skipping.
// A real owner clip can be added with SIXSTACK_SYNC_CLIP=<path> (never committed; skipped when absent).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ReelClip, TimelineSegment } from '../src/shared/studio';
import { buildClipJob } from '../src/main/studio/render';

import { getStyle } from '../src/main/studio/styles';
import { planFor, renderProject, runFfmpeg } from '../src/main/studio/pipeline';
import { createProject } from '../src/main/studio/projects';
import { FORMATS } from '../src/main/studio/formats';
import { offsets } from './helpers/av-sync';

function findTool(name: 'ffmpeg' | 'ffprobe'): string | undefined {
  const env = process.env[name.toUpperCase()];
  if (env && fs.existsSync(env)) return env;
  try {
    execFileSync(name, ['-version'], { stdio: 'ignore' });
    return name;
  } catch {
    return undefined;
  }
}
const FF = findTool('ffmpeg');
const PROBE = findTool('ffprobe');
const skip = !FF || !PROBE ? 'ffmpeg/ffprobe not installed' : false;
if (process.env.CI && (!FF || !PROBE)) test('ffmpeg is available on CI', () => assert.fail('ffmpeg and ffprobe are needed for the sync tests'));

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-sync-'));
const FPS = 30;
const SR = 48000;
const PERIOD = 0.5;
// The Windows build of ffmpeg used on CI has no libx264 (the app itself encodes with Media Foundation there).
const ENCODER = process.platform === 'win32' ? 'h264_mf' : 'libx264';
const SECONDS = 12;

function ff(args: string[]) {
  execFileSync(FF!, ['-v', 'error', '-y', ...args], { cwd: dir, stdio: ['ignore', 'ignore', 'pipe'] });
}

/** Flash on every 15th frame; a 20 ms beep starting at the same instant. A second track carries the same beeps as a "mic". */
function makeSyncClip(videoDelay = 0): string {
  const f = path.join(dir, videoDelay ? 'sync-late-video.mp4' : 'sync.mp4');
  if (fs.existsSync(f)) return f;
  const beep = `aevalsrc='if(lt(mod(t,${PERIOD}),0.02),0.8*sin(2*PI*1000*t),0)':s=${SR}:d=${SECONDS}`;
  ff([
    ...(videoDelay ? ['-itsoffset', String(videoDelay)] : []),
    '-f', 'lavfi', '-i', `color=c=black:s=320x180:r=${FPS}:d=${SECONDS},geq=lum='if(eq(mod(N,${PERIOD * FPS}),0),235,16)':cb=128:cr=128`,
    '-f', 'lavfi', '-i', beep,
    '-f', 'lavfi', '-i', beep,
    '-map', '0:v', '-map', '1:a', '-map', '2:a',
    '-c:v', ENCODER, ...(ENCODER === 'libx264' ? ['-preset', 'ultrafast'] : []), '-g', '15', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k', f,
  ]);
  return f;
}

function reelClip(file: string, seconds: number, extra: Partial<ReelClip> = {}): ReelClip {
  return { uid: 'sync', clipId: 'sync', videoFile: file, kills: 0, score: 0, tags: [], durationSec: seconds, width: 320, height: 180, fps: FPS, hasMic: true, useMic: false, hits: [],
    in: 0, out: seconds, cropX: 0.5, cropY: 0.5, cropZoom: 1, ...extra } as ReelClip;
}

/** Segments the planner would make: a normal stretch, a slow-mo stretch at `speed`, a normal stretch. */
function segments(speed: number): TimelineSegment[] {
  const mk = (kind: TimelineSegment['kind'], src: [number, number], out: [number, number]): TimelineSegment => ({ clipUid: 'sync', clipIndex: 0, kind, src, out, speed: (src[1] - src[0]) / (out[1] - out[0]) });
  const slowSrc = 2;
  const slowOut = Math.round((slowSrc / speed) * FPS) / FPS;
  return [mk('lead', [0.5, 2.5], [0, 2]), mk('slow-in', [2.5, 2.5 + slowSrc], [2, 2 + slowOut]), mk('tail', [2.5 + slowSrc, 7], [2 + slowOut, 2 + slowOut + (7 - 2.5 - slowSrc)])];
}

async function renderPieces(file: string, segs: TimelineSegment[], opts: { smooth?: 'none' | 'blend'; useMic?: boolean; seconds?: number } = {}): Promise<string> {
  const style = getStyle('raw');
  style.slowmo.smooth = opts.smooth ?? 'none';
  const clip = reelClip(file, opts.seconds ?? SECONDS, { useMic: !!opts.useMic });
  const work = fs.mkdtempSync(path.join(dir, 'work-'));
  const job = buildClipJob({ clip, segments: segs, size: { width: 320, height: 180 }, fps: FPS, style, preview: false, workDir: work, audioCount: 2 });
  await runFfmpeg(FF!, job, work, () => {});
  return job.output;
}

/** The sync the source clip itself has (a hardware encoder may start the picture a frame late): sound-minus-picture, in seconds. */
function sourceGap(): number {
  const o = offsets(makeSyncClip(), FPS);
  return o.reduce((sum, x) => sum + x.offset, 0) / o.length;
}

/** Every beep lands within one frame of where the source had it (a gap in the source stretches with slow-mo). */
function assertInSync(file: string, label: string, track = 0) {
  const gap = sourceGap();
  const o = offsets(file, FPS, track).map((x) => ({ ...x, offset: x.offset - gap * Math.round(x.stretch * 4) / 4 }));
  if (process.env.SYNC_VERBOSE) console.log(label, o.map((x) => `${x.t.toFixed(2)}:${(x.offset * 1000).toFixed(0)}`).join(' '));
  assert.ok(o.length >= 8, `${label}: found only ${o.length} beeps`);
  const worst = o.reduce((m, x) => (Math.abs(x.offset) > Math.abs(m.offset) ? x : m), o[0]);
  assert.ok(Math.abs(worst.offset) < 1 / FPS, `${label}: worst A/V offset ${(worst.offset * 1000).toFixed(1)} ms at ${worst.t.toFixed(2)} s (limit ${(1000 / FPS).toFixed(1)} ms)\n${o.map((x) => `${x.t.toFixed(2)}:${(x.offset * 1000).toFixed(0)}ms`).join(' ')}`);
}

for (const speed of [0.5, 0.45, 0.35]) {
  test(`slow-mo at ${speed}x keeps audio on the picture at both segment ends`, { skip, timeout: 120_000 }, async () => {
    const file = makeSyncClip();
    const out = await renderPieces(file, segments(speed));
    assertInSync(out, `speed ${speed}`);
  });
}

test('slow-mo with frame blending keeps audio on the picture', { skip, timeout: 120_000 }, async () => {
  const out = await renderPieces(makeSyncClip(), segments(0.5), { smooth: 'blend' });
  assertInSync(out, 'blend');
});

test('the mic track stays in sync with the picture through slow-mo too', { skip, timeout: 120_000 }, async () => {
  const out = await renderPieces(makeSyncClip(), segments(0.5), { useMic: true });
  assertInSync(out, 'mic', 1);
});

/** RMS envelope of an audio track, 10 ms steps. */
function envelope(file: string, track: number, from: number, to: number): number[] {
  const r = spawnSync(FF!, ['-v', 'error', '-ss', String(from), '-t', String(to - from), '-i', file, '-map', `0:a:${track}`, '-f', 'f32le', '-ac', '1', '-ar', '8000', '-'], { maxBuffer: 1 << 28 });
  const pcm = new Float32Array(r.stdout.buffer, r.stdout.byteOffset, Math.floor(r.stdout.length / 4));
  const step = 80;
  const out: number[] = [];
  for (let i = 0; i + step <= pcm.length; i += step) {
    let e = 0;
    for (let j = 0; j < step; j++) e += pcm[i + j] * pcm[i + j];
    out.push(Math.sqrt(e / step));
  }
  return out;
}

/** Lag in seconds (positive = `got` is late) that best lines `got` up with `want`, searched within +-0.15 s. */
function bestLag(want: number[], got: number[]): number {
  let best = 0;
  let bestScore = -Infinity;
  for (let lag = -15; lag <= 15; lag++) {
    let score = 0;
    for (let i = 20; i < want.length - 20; i++) score += want[i] * (got[i + lag] ?? 0);
    if (score > bestScore) {
      bestScore = score;
      best = lag;
    }
  }
  return best / 100;
}

// A real clip (never committed; point SIXSTACK_SYNC_CLIP at a local file) cut into normal / half speed / normal:
// the retimed sound's loudness shape must line up with the source's, stretched the same way, within one frame.
// Recorders often start the picture a frame or two after the sound; the retimed export keeps that gap instead of re-zeroing each stream.
test('a source whose picture starts after its sound keeps its own gap through slow-mo', { skip, timeout: 120_000 }, async () => {
  const file = makeSyncClip(2 / FPS);
  const base = offsets(file, FPS);
  const gap = base.reduce((s, x) => s + x.offset, 0) / base.length;
  assert.ok(Math.abs(gap + 2 / FPS) < 0.01, `the test clip should have a ${(2000 / FPS).toFixed(0)} ms gap, has ${(gap * 1000).toFixed(0)} ms`);
  const out = await renderPieces(file, segments(0.5));
  const o = offsets(out, FPS);
  // In slow-mo the gap is stretched with everything else: 65 ms of source becomes 130 ms at half speed.
  const err = (x: { offset: number; stretch: number }) => x.offset - gap * Math.round(x.stretch * 4) / 4;
  const worst = o.reduce((m, x) => (Math.abs(err(x)) > Math.abs(err(m)) ? x : m), o[0]);
  assert.ok(Math.abs(err(worst)) < 1 / FPS, `gap of ${(gap * 1000).toFixed(0)} ms became ${(worst.offset * 1000).toFixed(0)} ms at ${worst.t.toFixed(2)} s (x${worst.stretch.toFixed(1)} slower)`);
});

const REAL = process.env.SIXSTACK_SYNC_CLIP;
test('a real clip keeps its slow-mo audio in step with the original sound', { skip: skip || (!REAL || !fs.existsSync(REAL) ? 'set SIXSTACK_SYNC_CLIP to a local clip' : false), timeout: 300_000 }, async () => {
  const info = JSON.parse(execFileSync(PROBE!, ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', REAL!]).toString());
  const seconds = Math.min(10, Number(info.format.duration));
  assert.ok(seconds >= 8, 'the real clip needs at least 8 seconds');
  const v = info.streams.find((s: { codec_type: string }) => s.codec_type === 'video');
  const mk = (kind: TimelineSegment['kind'], src: [number, number], out: [number, number]): TimelineSegment => ({ clipUid: 'sync', clipIndex: 0, kind, src, out, speed: (src[1] - src[0]) / (out[1] - out[0]) });
  const segs = [mk('lead', [0.5, 2.5], [0, 2]), mk('slow-in', [2.5, 4.5], [2, 6]), mk('tail', [4.5, 7], [6, 8.5])];
  const clip = reelClip(REAL!, seconds, { width: v.width, height: v.height, hasMic: false });
  const work = fs.mkdtempSync(path.join(dir, 'real-'));
  const job = buildClipJob({ clip, segments: segs, size: { width: 320, height: 180 }, fps: FPS, style: getStyle('raw'), preview: true, workDir: work, audioCount: 1 });
  await runFfmpeg(FF!, job, work, () => {});
  const original = envelope(REAL!, 0, 0, seconds);
  assert.ok(original.some((e) => e > 0.01), 'the real clip is silent');
  for (const s of segs) {
    const want: number[] = [];
    const frames = Math.round((s.out[1] - s.out[0]) * 100);
    for (let i = 0; i < frames; i++) {
      const at = (s.src[0] + (i / 100) * s.speed) * 100;
      const lo = Math.floor(at);
      want.push((original[lo] ?? 0) * (1 - (at - lo)) + (original[lo + 1] ?? 0) * (at - lo));
    }
    const got = envelope(job.output, 0, s.out[0], s.out[1]);
    const lag = bestLag(want, got);
    assert.ok(Math.abs(lag) < 1 / FPS, `${s.kind} segment (${s.speed.toFixed(2)}x): sound is ${(lag * 1000).toFixed(0)} ms off the original timing`);
  }
});

test('through the whole export: slow-mo around a kill leaves sound and picture together', { skip, timeout: 240_000 }, async () => {
  const file = makeSyncClip();
  const p = createProject({ name: 'Sync', styleId: 'montage', format: 'tiktok' });
  // Everything that would change picture brightness or timing is off, so the flashes stay clean to find.
  p.style = { ...getStyle('montage'), beatSync: false, flash: { ...getStyle('montage').flash, on: false }, zoom: { ...getStyle('montage').zoom, on: false }, fadeOut: 0,
    grade: { contrast: 1, saturation: 1, brightness: 0, gamma: 1, vignette: 0, sharpen: 0 }, leadIn: [3, 3], tail: [1.5, 1.5], speedRange: [1, 1], mix: { game: 1, mic: 1, music: 1, duck: false } };
  p.mix = { game: 1, mic: 1, music: 1, duck: false };
  p.music = null;
  p.captions = [];
  p.clips = [reelClip(file, SECONDS, { hits: [5.2], kills: 1, score: 100, hero: 'Hela' })];
  p.fps = FPS;
  const tl = planFor(p, null, FPS, FORMATS[p.format].maxSeconds);
  assert.ok(tl.segments.some((s) => s.speed < 0.8), 'the plan has no slow-mo to check');
  const files = await renderProject({ ffmpeg: FF!, project: p, analysis: null, req: { preview: true, formats: [p.format], noMusicCopy: false, gpu: false },
    studioDir: path.join(dir, 'e2e-studio'), reelsDir: path.join(dir, 'e2e-reels'), encoder: { name: process.platform === 'win32' ? 'h264_mf' : 'libx264' }, onProgress() {} });
  assertInSync(files[0], 'export');
});
