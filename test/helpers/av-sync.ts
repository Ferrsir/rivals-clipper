// Measures A/V sync of a rendered file made from the flash+beep test clip (see studio-av-sync.test.ts):
// the clip has a bright frame and a 20 ms 1 kHz beep starting at the same instant every half second.
import { spawnSync } from 'node:child_process';

const FF = process.env.FFMPEG && process.env.FFMPEG.length ? process.env.FFMPEG : 'ffmpeg';
const SR = 48000;

export interface Flash {
  start: number;
  /** Seconds the flash stays on screen: 1/fps at normal speed, longer in slow-mo. */
  length: number;
}

/** Runs of bright frames, in seconds. */
export function flashes(file: string, fps: number): Flash[] {
  const r = spawnSync(FF, ['-v', 'error', '-i', file, '-map', '0:v:0', '-vf', 'scale=16:9,format=gray', '-f', 'rawvideo', '-'], { maxBuffer: 1 << 28 });
  const buf = r.stdout;
  const frame = 16 * 9;
  const out: Flash[] = [];
  let open: Flash | null = null;
  for (let i = 0; i * frame < buf.length; i++) {
    let sum = 0;
    for (let j = 0; j < frame; j++) sum += buf[i * frame + j];
    const bright = sum / frame > 120;
    if (bright && !open) {
      open = { start: i / fps, length: 1 / fps };
      out.push(open);
    } else if (bright && open) open.length += 1 / fps;
    else open = null;
  }
  return out;
}

/** Energy-weighted centre time of each beep (seconds). The centre, not the first sample: time-stretching smears an onset a little. */
export function beepCentres(file: string, track = 0): number[] {
  const r = spawnSync(FF, ['-v', 'error', '-i', file, '-map', `0:a:${track}`, '-f', 'f32le', '-ac', '1', '-ar', String(SR), '-'], { maxBuffer: 1 << 28 });
  const pcm = new Float32Array(r.stdout.buffer, r.stdout.byteOffset, Math.floor(r.stdout.length / 4));
  const out: number[] = [];
  let weight = 0;
  let moment = 0;
  let quiet = 1e9;
  const close = () => {
    if (weight > 0) out.push(moment / weight / SR);
    weight = 0;
    moment = 0;
  };
  for (let i = 0; i < pcm.length; i++) {
    const e = Math.abs(pcm[i]);
    if (e > 0.02) {
      if (quiet > SR * 0.1) close();
      weight += e * e;
      moment += e * e * i;
      quiet = 0;
    } else quiet++;
  }
  close();
  return out;
}

/** Beep centre minus where its flash says it should be, in seconds (positive = sound late), paired by nearest flash. */
export function offsets(file: string, fps: number, track = 0): { t: number; offset: number; stretch: number }[] {
  const fl = flashes(file, fps);
  return beepCentres(file, track).map((c) => {
    // A flash of length L = 1/(fps*speed) holds a beep of 0.02/speed, whose centre is 0.01/speed in.
    const expected = (f: Flash) => f.start + 0.01 * f.length * fps;
    const nearest = fl.reduce((best, f) => (Math.abs(expected(f) - c) < Math.abs(expected(best) - c) ? f : best), fl[0]);
    return { t: nearest.start, offset: c - expected(nearest), stretch: nearest.length * fps };
  });
}
