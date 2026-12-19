import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PortraitBook, medianPortrait, portraitError } from '../src/main/vision/portrait';
import type { View } from '../src/main/vision/image';

const W = 34, H = 36;

// Synthetic stand-ins: a face-like pattern per "hero" plus a background that moves every frame (the HUD
// portrait has an animated glow behind the face; one frame of it never matches another).
function face(seed: number): Uint8Array {
  const f = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const dx = (x - 17) / 9, dy = (y - 18) / 11;
    const inFace = dx * dx + dy * dy < 1;
    const eye = Math.abs(dx * 1.8) > 0.35 && Math.abs(dx * 1.8) < 0.9 && Math.abs(dy + 0.15 * (seed + 1)) < 0.18 * (seed + 1);
    const stripe = (seed === 1 && Math.abs(dx) < 0.12) ? 70 : 0;
    f[y * W + x] = inFace ? (eye ? 25 : 150 + stripe) : 120;
  }
  return f;
}
let rnd = 1;
const noise = () => { const v = Math.sin(rnd++ * 12.9898) * 43758.5453; return v - Math.floor(v); };
function animated(base: Uint8Array, strength = 70): Uint8Array {
  const out = new Uint8Array(base);
  const blobs = Array.from({ length: 2 }, () => ({ x: noise() * W, y: noise() * H, r: 3 + noise() * 3 }));
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++)
    for (const b of blobs) if ((x - b.x) ** 2 + (y - b.y) ** 2 < b.r * b.r) out[y * W + x] = Math.min(255, out[y * W + x] + strength);
  return out;
}
const view = (luma: Uint8Array): View => ({ id: 'portrait', w: W, h: H, u: 0.25, mask: new Uint8Array(W * H), luma });
const frames = (base: Uint8Array, n = 9) => Array.from({ length: n }, () => animated(base));

test('a portrait with a moving background is never still, but its median over a second matches', () => {
  const dp = face(0);
  const a = animated(dp), b = animated(dp);
  assert.ok((portraitError(a, b) ?? 1) > 0.15, 'single frames differ too much to be "steady"');
  const m1 = medianPortrait(frames(dp)), m2 = medianPortrait(frames(dp));
  assert.ok((portraitError(m1, m2) ?? 1) < 0.32, `medians agree (${portraitError(m1, m2)})`);
});

test('a hero learned once from a clear name read is recognised later through a different moving background', () => {
  const book = new PortraitBook();
  const dp = face(0), other = face(1);
  assert.equal(book.learn('Deadpool', view(medianPortrait(frames(dp)))), true);
  assert.equal(book.match(view(medianPortrait(frames(dp)))), 'Deadpool');
  // A different face is not Deadpool.
  assert.notEqual(book.match(view(medianPortrait(frames(other)))), 'Deadpool');
});

test('learning is refused for a flat portrait (menu, fade, death screen)', () => {
  const book = new PortraitBook();
  assert.equal(book.learn('Deadpool', view(new Uint8Array(W * H).fill(40))), false);
});
