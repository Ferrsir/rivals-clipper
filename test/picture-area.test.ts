import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { aspectFromSamples, findPictureBars, pictureAspect, pictureArea, pictureCrop, SAMPLE_ROWS } from '../src/main/capture/picture-area';
import { LocalRecorder } from '../src/main/capture/local-recorder';
import { DEFAULT_SETTINGS } from '../src/main/settings';
import { layoutFor, region } from '../src/main/vision/layout';

/** Gray sample frames of a `width`-wide window whose picture spans [from, to): bright content there, black elsewhere. */
function frames(width: number, from: number, to: number, n = 6, level = 90): Uint8Array[] {
  return Array.from({ length: n }, (_, k) => {
    const f = new Uint8Array(width * SAMPLE_ROWS);
    for (let y = 0; y < SAMPLE_ROWS; y++) for (let x = from; x < to; x++) f[y * width + x] = (level + ((x * 7 + y * 3 + k * 11) % 60)) & 255;
    return f;
  });
}

test('black bars on both sides are found, with the picture aspect snapped to 2.39', () => {
  // A 3440x1080 window with a 2.39:1 picture in the middle.
  const width = 3440, height = 1080;
  const pic = Math.round(height * 2.39); // 2581
  const left = Math.floor((width - pic) / 2);
  const bars = findPictureBars(frames(width, left, left + pic), width)!;
  assert.ok(bars && bars.left >= left - 2 && bars.left <= left + 2 && bars.left === bars.right);
  assert.equal(pictureAspect(width, height, bars), 2.39);
});

test('a window the picture fills has no bars, even with dark edges in a dark scene', () => {
  const width = 1920;
  const bars = findPictureBars(frames(width, 0, width), width)!;
  assert.deepEqual(bars, { left: 0, right: 0 });
  assert.equal(pictureAspect(1920, 1080, bars), 0);
});

test('a black loading screen or one-sided darkness is not mistaken for bars', () => {
  const width = 1920;
  assert.equal(findPictureBars(frames(width, 0, 0), width), undefined, 'all black');
  assert.equal(findPictureBars(frames(width, 400, width), width), undefined, 'dark on the left only');
});

test('a manual aspect wins over the detected one; 0 follows the detection', () => {
  pictureArea.detected = 2.39;
  assert.equal(pictureArea.effective(0), 2.39);
  assert.equal(pictureArea.effective(1.78), 1.78);
  pictureArea.detected = 0;
});

test('HUD regions are anchored to the detected picture, not the window edge', () => {
  const wide = layoutFor(3440, 1080, 1, undefined, 2.39);
  const full = layoutFor(3440, 1080, 1, undefined, 0);
  // The kill feed hugs the picture's right edge, so it moves in by the bar width.
  assert.ok(region(wide, 'feed').srcX + region(wide, 'feed').srcW < region(full, 'feed').srcX + region(full, 'feed').srcW - 400);
});

test('top and bottom bars (a 2.39:1 picture in a 16:9 window) are found from the rows sample', () => {
  const width = 1920, height = 1080;
  const pic = Math.round(width / 2.39); // 803 rows of picture
  const top = Math.floor((height - pic) / 2);
  assert.equal(aspectFromSamples(frames(width, 0, width), frames(height, top, top + pic), { width, height }), 2.39);
  assert.equal(aspectFromSamples(frames(width, 0, width), frames(height, 0, height), { width, height }), 0, 'no bars at all');
  assert.equal(aspectFromSamples(frames(width, 0, width), frames(height, 300, height), { width, height }), 0, 'dark at the top only is the scene');
});

test('side bars win over dark rows, and the crop matches the bar direction', () => {
  const width = 3440, height = 1080;
  const pic = Math.round(height * 2.39), left = Math.floor((width - pic) / 2);
  assert.equal(aspectFromSamples(frames(width, left, left + pic), frames(height, 100, height - 100), { width, height }), 2.39);
  const side = pictureCrop(3440, 1080, 2.39);
  assert.ok(side.left > 0 && side.left === side.right && side.top === 0 && side.bottom === 0);
  const band = pictureCrop(1920, 1080, 2.39);
  assert.ok(band.top > 0 && band.top === band.bottom && band.left === 0 && band.right === 0);
  assert.ok(Math.abs((1080 - 2 * band.top) - 1920 / 2.39) <= 4);
  assert.deepEqual(pictureCrop(1920, 1080, 0), { left: 0, right: 0, top: 0, bottom: 0 });
});

test('with top/bottom bars the HUD regions move down into the picture and shrink with it', () => {
  const boxed = layoutFor(1920, 1080, 1, undefined, 2.39);
  const full = layoutFor(1920, 1080, 1, undefined, 0);
  const top = (1080 - 1920 / 2.39) / 2;
  assert.ok(Math.abs(region(boxed, 'feed').srcY - (region(full, 'feed').srcY * (1920 / 2.39) / 1080 + top)) <= 3);
  assert.ok(region(boxed, 'portrait').srcY + region(boxed, 'portrait').srcH <= 1080 - top + 2, 'portrait stays above the bottom bar');
});

const fixture = fs.readFileSync(path.join(__dirname, '../../test/fixtures/gop10.mpegts'));
function recorder(detect: (() => Promise<number | undefined>) | undefined, size = { width: 3440, height: 1080 }) {
  const argv: string[][] = [];
  const rec = new LocalRecorder(() => {}, {
    ffmpeg: async () => 'synthetic-capture',
    probe: async () => ({ ok: true, ...size, encoder: { id: 'mf', gpuFrames: false }, adapters: [], tried: [] }),
    probeSize: async () => size,
    audioHelperPath: () => undefined,
    ...(detect ? { detectPicture: detect } : {}),
    spawnVideo: (_bin: string, args: string[]) => {
      argv.push(args);
      const events = new EventEmitter();
      const c = Object.assign(events, {
        stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
        exitCode: null as number | null, signalCode: null as string | null,
        kill() { this.exitCode = 0; queueMicrotask(() => events.emit('close', 0)); return true; },
      });
      queueMicrotask(() => c.stdout.write(fixture));
      return c as unknown as ChildProcessWithoutNullStreams;
    },
  });
  return { rec, argv };
}
const crops = (args: string[]) => args.find((a) => a.startsWith('gfxcapture'))!;

test('recording starts cropped to the picture when the aspect setting is 0 (automatic)', async (t) => {
  const { rec, argv } = recorder(async () => 2.39);
  t.after(() => rec.stop());
  await rec.start({ ...DEFAULT_SETTINGS, hudAspect: 0 }, {} as never, '.');
  assert.match(crops(argv[0]), /crop_left=\d+:crop_right=\d+/);
  assert.equal(pictureArea.detected, 2.39);
  const m = /crop_left=(\d+)/.exec(crops(argv[0]))!;
  assert.ok(Math.abs(3440 - 2 * Number(m[1]) - 1080 * 2.39) <= 4);
});

test('a manual aspect overrides detection and no black-bar search runs', async (t) => {
  let searched = false;
  const { rec, argv } = recorder(async () => { searched = true; return 1.5; });
  t.after(() => rec.stop());
  await rec.start({ ...DEFAULT_SETTINGS, hudAspect: 1.78 }, {} as never, '.');
  assert.equal(searched, false);
  assert.match(crops(argv[0]), /crop_left=/);
  assert.equal(pictureArea.detected, 0);
});

test('a picture wider than the window is cropped top and bottom', async (t) => {
  const { rec, argv } = recorder(async () => 2.39, { width: 1920, height: 1080 });
  t.after(() => rec.stop());
  await rec.start({ ...DEFAULT_SETTINGS, hudAspect: 0 }, {} as never, '.');
  const m = /crop_top=(\d+):crop_bottom=(\d+)/.exec(crops(argv[0]))!;
  assert.ok(m && m[1] === m[2]);
  assert.doesNotMatch(crops(argv[0]), /crop_left/);
  assert.ok(Math.abs(1080 - 2 * Number(m[1]) - 1920 / 2.39) <= 4);
});

test('no bars found: the whole window is recorded', async (t) => {
  const { rec, argv } = recorder(async () => 0);
  t.after(() => rec.stop());
  await rec.start({ ...DEFAULT_SETTINGS, hudAspect: 0 }, {} as never, '.');
  assert.doesNotMatch(crops(argv[0]), /crop_left/);
});
