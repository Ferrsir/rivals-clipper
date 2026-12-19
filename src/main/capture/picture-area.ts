// Finds the game picture inside the captured window: when the game is wider than its window (or the
// window is wider than the game picture, e.g. a ~2.39:1 picture in a 21:9+ window) the rest is black bars.
// The recorder crops them away and the HUD layout is anchored to the picture, not the window.
// Screen only: this looks at a few captured frames, nothing else.

import { spawn } from 'node:child_process';
import { gameWindowSource } from './encoder';

/** Captured frames are averaged down to this many rows, so a one-row HUD element still lights its column. */
export const SAMPLE_ROWS = 36;
const FRAMES = 6;
/** Average brightness (0-255) at or under this over every sampled frame = a black bar. */
const BLACK = 5;
/** A picture column is any column that gets at least this bright at some point. */
const LIT = 40;
const COMMON_ASPECTS = [4 / 3, 5 / 4, 3 / 2, 16 / 10, 16 / 9, 21 / 9, 2.37, 2.39, 32 / 9];

export interface PictureBars {
  /** Black columns on each side, in captured pixels (always even). */
  left: number;
  right: number;
  /** Black rows above and below (letterbox: a picture wider than its window). */
  top?: number;
  bottom?: number;
}

/** Pixels to crop from each edge so only a picture of `aspect` (width / height) is left. 0 = nothing to crop. */
export function pictureCrop(width: number, height: number, aspect: number): Required<PictureBars> {
  const none = { left: 0, right: 0, top: 0, bottom: 0 };
  if (!(aspect > 0) || !width || !height) return none;
  if (aspect < width / height) {
    const side = Math.max(0, Math.floor((width - height * aspect) / 4) * 2);
    return { ...none, left: side, right: side };
  }
  const band = Math.max(0, Math.floor((height - width / aspect) / 4) * 2);
  return { ...none, top: band, bottom: band };
}

/**
 * Bars from sampled frames: `frames` are gray, `width` x `rows` each, a few seconds apart. Returns undefined
 * when it can't tell (a black loading screen, one-sided darkness), and zero bars when the picture fills the window.
 */
export function findPictureBars(frames: Uint8Array[], width: number, rows = SAMPLE_ROWS): PictureBars | undefined {
  if (!frames.length || width < 64 || frames.some((f) => f.length !== width * rows)) return undefined;
  const peak = new Uint8Array(width);
  for (const f of frames) for (let y = 0; y < rows; y++) for (let x = 0; x < width; x++) {
    const v = f[y * width + x];
    if (v > peak[x]) peak[x] = v;
  }
  const lit = peak.reduce((n, v) => n + (v >= LIT ? 1 : 0), 0);
  // Nearly everything dark (a loading screen, a fade): nothing to judge from yet.
  if (lit < width * 0.25) return undefined;
  let left = 0;
  while (left < width && peak[left] <= BLACK) left++;
  let right = 0;
  while (right < width - left && peak[width - 1 - right] <= BLACK) right++;
  if (left + right < width * 0.02) return { left: 0, right: 0 };
  // Bars are symmetric. Dark on one side only is the scene, not the window.
  if (Math.abs(left - right) > Math.max(6, width * 0.01)) return undefined;
  const bar = Math.floor(((left + right) / 2) / 2) * 2;
  return { left: bar, right: bar };
}

/** Width / height of the picture left after the bars, snapped to a common ratio when it is within ~0.6%. */
export function pictureAspect(width: number, height: number, bars: PictureBars): number {
  const tb = (bars.top ?? 0) + (bars.bottom ?? 0);
  if (bars.left + bars.right + tb === 0) return 0;
  const raw = (width - bars.left - bars.right) / (height - tb);
  const near = COMMON_ASPECTS.find((a) => Math.abs(raw - a) / a < 0.006);
  return Math.round((near ?? raw) * 1000) / 1000;
}

/**
 * Samples the game window for a couple of seconds and returns the picture aspect ratio, 0 when the picture
 * fills the window, or undefined when it couldn't be told (try again later).
 */
export async function detectPictureAspect(
  ffmpeg: string,
  size: { width: number; height: number },
  opts: { timeoutMs?: number; spawnImpl?: typeof spawn } = {},
): Promise<number | undefined> {
  // Each output frame stacks the columns sample (width x SAMPLE_ROWS) over a transposed rows sample
  // (height x SAMPLE_ROWS, padded to the width), so one pass finds side bars and top/bottom bars.
  const rows = size.height <= size.width;
  const vf = rows
    ? `hwdownload,format=bgra,format=gray,split[a][b];[a]scale=iw:${SAMPLE_ROWS}:flags=area[c];` +
      `[b]scale=${SAMPLE_ROWS}:ih:flags=area,transpose=0,pad=${size.width}:${SAMPLE_ROWS}:0:0[d];[c][d]vstack`
    : `hwdownload,format=bgra,scale=iw:${SAMPLE_ROWS}:flags=area,format=gray`;
  const args = [
    '-hide_banner', '-nostdin', '-loglevel', 'error',
    '-f', 'lavfi', '-i', gameWindowSource(3),
    '-vf', vf,
    '-frames:v', String(FRAMES), '-f', 'rawvideo', '-pix_fmt', 'gray', 'pipe:1',
  ];
  const data = await new Promise<Buffer | undefined>((resolve) => {
    let proc: ReturnType<typeof spawn>;
    try {
      proc = (opts.spawnImpl ?? spawn)(ffmpeg, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    } catch {
      return resolve(undefined);
    }
    const chunks: Buffer[] = [];
    const timer = setTimeout(() => { proc.kill(); resolve(undefined); }, opts.timeoutMs ?? 8000);
    proc.stdout?.on('data', (d: Buffer) => chunks.push(d));
    proc.on('error', () => { clearTimeout(timer); resolve(undefined); });
    proc.on('close', () => { clearTimeout(timer); resolve(Buffer.concat(chunks)); });
  });
  if (!data) return undefined;
  const half = size.width * SAMPLE_ROWS;
  const frameBytes = rows ? half * 2 : half;
  if (data.length < frameBytes * FRAMES) return undefined;
  const at = (i: number) => data.subarray(i * frameBytes, (i + 1) * frameBytes);
  const columns = Array.from({ length: FRAMES }, (_, i) => new Uint8Array(at(i).subarray(0, half)));
  const lines = rows
    ? Array.from({ length: FRAMES }, (_, i) => {
      const f = at(i).subarray(half), out = new Uint8Array(size.height * SAMPLE_ROWS);
      for (let y = 0; y < SAMPLE_ROWS; y++) out.set(f.subarray(y * size.width, y * size.width + size.height), y * size.height);
      return out;
    })
    : undefined;
  return aspectFromSamples(columns, lines, size);
}

/** Side bars come first; top/bottom bars count only when the sides are clear (a windowbox keeps its sides). */
export function aspectFromSamples(columns: Uint8Array[], lines: Uint8Array[] | undefined, size: { width: number; height: number }): number | undefined {
  const sides = findPictureBars(columns, size.width);
  if (!sides) return undefined;
  if (sides.left + sides.right > 0 || !lines) return pictureAspect(size.width, size.height, sides);
  const tb = findPictureBars(lines, size.height);
  if (!tb) return 0;
  return pictureAspect(size.width, size.height, { left: 0, right: 0, top: tb.left, bottom: tb.right });
}

/**
 * The picture aspect the recorder found for this capture. Kill detection reads it so its HUD regions line up
 * with the picture, not the black bars around it. 0 = the picture fills the window.
 */
export const pictureArea = {
  detected: 0,
  /** The manual "Game picture aspect ratio" wins when set; otherwise what was detected. */
  effective(manual: number): number {
    return manual > 0 ? manual : this.detected;
  },
};
