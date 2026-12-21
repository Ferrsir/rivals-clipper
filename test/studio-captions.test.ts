// Studio captions burned into a real frame: special characters survive, long words and long lines wrap
// inside the platform safe area on 9:16 (and the other shapes), and emoji the font cannot draw don't leave boxes.
// Needs ffmpeg and a bold system font (the render tests need both too); skips without them.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { textFilters, wrapText } from '../src/main/studio/render';
import { findFont } from '../src/main/studio/pipeline';
import { FORMATS } from '../src/main/studio/formats';
import { getStyle } from '../src/main/studio/styles';

const FF = (() => {
  const env = process.env.FFMPEG;
  if (env && fs.existsSync(env)) return env;
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    return 'ffmpeg';
  } catch {
    return undefined;
  }
})();
const FONT = findFont();
const skip = !FF ? 'ffmpeg not installed' : !FONT ? 'no bold system font found' : false;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-captions-'));
if (FONT) fs.copyFileSync(FONT, path.join(dir, 'caption-font' + path.extname(FONT)));

interface Box {
  left: number;
  right: number;
  top: number;
  bottom: number;
  pixels: number;
}

/** Burn `text` into a black frame the way an export does, and return the box the white letters cover. */
function burn(text: string, fmtId: 'tiktok' | 'youtube', opts: { position?: 'top' | 'middle' | 'bottom'; uppercase?: boolean; outro?: boolean } = {}): { box: Box; filters: string[]; size: { width: number; height: number }; work: string } {
  const format = FORMATS[fmtId];
  const size = fmtId === 'tiktok' ? { width: 1080, height: 1920 } : { width: 1920, height: 1080 };
  const style = getStyle('story');
  style.captions = { ...style.captions, position: opts.position ?? 'bottom', uppercase: !!opts.uppercase };
  const work = fs.mkdtempSync(path.join(dir, 'w-'));
  fs.copyFileSync(FONT!, path.join(work, 'caption-font' + path.extname(FONT!)));
  const timeline = { introEnd: 0, duration: 5, captions: opts.outro ? [] : [{ text, start: 0, end: 5 }] } as any;
  const filters = textFilters({ timeline, style, format, size, workDir: work, fontFile: path.join(work, 'caption-font' + path.extname(FONT!)), outro: opts.outro ? { text, seconds: 5 } : undefined });
  const r = spawnSync(FF!, ['-v', 'error', '-f', 'lavfi', '-i', `color=c=black:s=${size.width}x${size.height}:r=10:d=3`, '-vf', filters.join(','), '-ss', '1.5', '-frames:v', '1', '-pix_fmt', 'gray', '-f', 'rawvideo', '-'], { cwd: work, maxBuffer: 1 << 28 });
  assert.equal(r.status, 0, `ffmpeg failed for ${JSON.stringify(text)}: ${r.stderr}`);
  const buf = r.stdout;
  assert.equal(buf.length, size.width * size.height);
  const box: Box = { left: size.width, right: -1, top: size.height, bottom: -1, pixels: 0 };
  for (let y = 0; y < size.height; y++)
    for (let x = 0; x < size.width; x++)
      if (buf[y * size.width + x] > 128) {
        box.pixels++;
        if (x < box.left) box.left = x;
        if (x > box.right) box.right = x;
        if (y < box.top) box.top = y;
        if (y > box.bottom) box.bottom = y;
      }
  return { box, filters, size, work };
}

function assertInSafeArea(text: string, fmtId: 'tiktok' | 'youtube', opts: Parameters<typeof burn>[2] = {}) {
  const { box, size } = burn(text, fmtId, opts);
  const safe = FORMATS[fmtId].safe;
  assert.ok(box.pixels > 50, `${JSON.stringify(text)}: nothing was drawn`);
  const pad = 6; // the black outline is not counted, the letters can touch the edge of the area
  assert.ok(box.left >= size.width * safe.left - pad, `${JSON.stringify(text)}: starts at x=${box.left}, safe area starts at ${Math.round(size.width * safe.left)}`);
  assert.ok(box.right <= size.width * (1 - safe.right) + pad, `${JSON.stringify(text)}: ends at x=${box.right}, safe area ends at ${Math.round(size.width * (1 - safe.right))}`);
  assert.ok(box.top >= size.height * safe.top - pad, `${JSON.stringify(text)}: starts at y=${box.top}, safe area starts at ${Math.round(size.height * safe.top)}`);
  assert.ok(box.bottom <= size.height * (1 - safe.bottom) + pad, `${JSON.stringify(text)}: ends at y=${box.bottom}, safe area ends at ${Math.round(size.height * (1 - safe.bottom))}`);
  return box;
}

const AWKWARD = [
  "Don't miss: 100% of the plays",
  'Final 3/3 — "no way" [clutch]; (100%) \\o/ #1 = ok, 50% off',
  "It's 'the' one: 5:30 @ 100% 50%+ 10%% \\n \\: \\' %{pts}",
  'WWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWW',
  'supercalifragilisticexpialidocious_and_then_some_more_without_any_spaces_at_all_ok',
  'https://example.invalid/this/is/a/very/long/link/that/has/no/spaces/at/all?x=1',
  'MMMM WWWW MMMM WWWW MMMM WWWW MMMM WWWW MMMM WWWW',
  'a b c d e f g h i j k l m n o p q r s t u v w x y z a b c d e f g h i j k l m n o p q r s t u v w x y z a b c d e f g h i j k l m n o p q r s t u v w x y z',
];

for (const text of AWKWARD) {
  for (const upper of [false, true]) {
    test(`9:16 caption stays in the safe area${upper ? ' (capitals)' : ''}: ${text.slice(0, 32)}`, { skip, timeout: 60_000 }, () => {
      assertInSafeArea(text, 'tiktok', { uppercase: upper });
    });
  }
}

test('captions in the other positions and on landscape stay in their safe area', { skip, timeout: 120_000 }, () => {
  for (const position of ['top', 'middle', 'bottom'] as const) {
    assertInSafeArea('They said Hela was a support and they were all wrong about it, the whole lobby saw it', 'tiktok', { position });
    assertInSafeArea('supercalifragilisticexpialidocious_and_then_some_more_without_any_spaces_at_all_ok', 'youtube', { position });
  }
  assertInSafeArea('Comment who wins: Hela vs Magik, 100%', 'tiktok', { outro: true });
});

test('special characters never reach the filter graph and are drawn as written', { skip, timeout: 60_000 }, () => {
  const text = "It's: 100% [a];b,c=d \\ \"q\"";
  const { filters } = burn(text, 'tiktok');
  assert.ok(filters.every((f) => !f.includes("It's") && !f.includes('100%')), 'caption text must be read from a file, not pasted into the filter');
  assert.ok(filters.every((f) => /expansion=none/.test(f)), '% sequences must not expand');
});

test('emoji the font cannot draw are dropped instead of drawn as boxes', { skip, timeout: 60_000 }, () => {
  const plain = burn('GG easy', 'tiktok').box;
  for (const text of ['GG easy 🔥🔥', '🔥 GG easy', 'GG 😀 easy', 'GG easy 👍🏽', 'GG easy ❤️', 'GG easy 🇨🇦', 'GG easy 👨‍👩‍👧']) {
    const b = burn(text, 'tiktok').box;
    assert.ok(Math.abs(b.pixels - plain.pixels) / plain.pixels < 0.02 && Math.abs(b.left - plain.left) < 4 && Math.abs(b.right - plain.right) < 4, `${text}: drew ${b.pixels}px ${b.left}-${b.right} vs ${plain.pixels}px ${plain.left}-${plain.right}`);
  }
});

test('wrapText breaks a word longer than the line and keeps every word', () => {
  const lines = wrapText('Hela supercalifragilisticexpialidocious wins', 12);
  assert.ok(lines.every((l) => l.length <= 12), lines.join('|'));
  assert.equal(lines.join('').replace(/\s/g, ''), 'Helasupercalifragilisticexpialidociouswins');
});

test('a caption longer than three lines shrinks rather than losing its end', { skip, timeout: 60_000 }, () => {
  const text = 'one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty';
  const { work } = burn(text, 'tiktok');
  const drawn = fs.readFileSync(path.join(work, 'cap0.txt'), 'utf8');
  assert.equal(drawn.replace(/\s+/g, ' '), text);
  assert.ok(drawn.split('\n').length <= 4, drawn);
});

test('each overlay stages a local font by script and keeps Latin on the original face', () => {
  const fonts = fs.mkdtempSync(path.join(dir, 'fonts with spaces-'));
  const workDir = fs.mkdtempSync(path.join(dir, 'job-'));
  for (const name of ['meiryo.ttc', 'malgunbd.ttf', 'msyhbd.ttc']) fs.writeFileSync(path.join(fonts, name), name);
  const captions = ['Hello!', '中文', '漢字とカナ', '한국어 漢字', '中文 again'].map((text, start) => ({ text, start, end: start + 1 }));
  const render = () => textFilters({
    timeline: { introEnd: 0, duration: 5, captions } as any,
    format: FORMATS.tiktok, size: { width: 1080, height: 1920 }, style: getStyle('story'),
    workDir, fontFile: path.join(workDir, 'caption-font.ttf'),
  }, fonts).map((filter) => filter.match(/fontfile=([^:]+)/)?.[1]);
  assert.deepEqual(render(), ['caption-font.ttf', 'caption-msyhbd.ttc', 'caption-meiryo.ttc', 'caption-malgunbd.ttf', 'caption-msyhbd.ttc']);
  assert.equal(fs.readFileSync(path.join(workDir, 'caption-meiryo.ttc'), 'utf8'), 'meiryo.ttc');
  fs.unlinkSync(path.join(fonts, 'msyhbd.ttc'));
  assert.equal(render()[1], 'caption-meiryo.ttc');
  fs.rmSync(fonts, { recursive: true });
  assert.deepEqual(render(), captions.map(() => 'caption-font.ttf'));
});
