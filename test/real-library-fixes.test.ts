// Regressions found by replaying a real 750-clip library (v0.5.x clips). Everything here is synthetic:
// reads and sidecars are invented to have the same shapes as the problems seen, no real footage or names.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { execFileSync, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cleanVictimName, dedupeKills, migrateSidecar, normalizeHero } from '../src/main/clip-clean';
import { scoreClip } from '../src/main/scoring';
import { listClips, sidecarPath, updateSidecar, writeSidecar } from '../src/main/clip-store';
import { layoutFor, region } from '../src/main/vision/layout';
import { LocalRecorder } from '../src/main/capture/local-recorder';
import { DEFAULT_SETTINGS } from '../src/main/settings';
import type { ClipEvent, ClipSidecar } from '../src/shared/types';
import type { SavedVideo } from '../src/main/capture/types';

const kill = (at: number, extra: Partial<ClipEvent> = {}): ClipEvent => ({ type: 'kill', at, ...extra });
const sidecar = (over: Partial<ClipSidecar>): ClipSidecar => ({
  version: 1, id: 'c', videoFile: '/x/c.mp4', createdAt: 1, startTimeEpoch: 1000, durationMs: 7000, trigger: 'auto',
  match: {}, events: [], ultUsedBeforeKills: false, video: { width: 2584, height: 1080, fps: 60 }, audioTracks: [], useMic: false,
  score: 1, tags: [], scoreBreakdown: {}, ...over,
});

// ---------- 1. one hero id ----------

test('every spelling of a hero maps to one display name', () => {
  for (const raw of ['DEADPOOL', 'Deadpool', 'deadpool', 'Dead Pool', 'IE NM  ND DEADPOOL', 'GALACTALSAYS TO DEADPOOL', 'DEADPQOOL', 'CBSBEADPOOL'])
    assert.equal(normalizeHero(raw), 'Deadpool', raw);
  assert.equal(normalizeHero('MAGIK'), 'Magik');
  assert.equal(normalizeHero('CLOAK & DAGGER'), 'Cloak & Dagger');
  assert.equal(normalizeHero('ELSA BLOODS ZED E'), 'Elsa Bloodstone');
  assert.equal(normalizeHero('unknown'), undefined);
  assert.equal(normalizeHero('FRIENDLY MAILBOX'), undefined);
  assert.equal(normalizeHero(undefined), undefined);
});

test('an old sidecar with raw hero text migrates on read, tags included', () => {
  const old = sidecar({ hero: 'DEADPOOL', tags: ['hero:DEADPOOL', '2k', 'double'], events: [kill(2000, { myHero: 'DEADPOOL' }), kill(4000, { myHero: 'Deadpool' })] });
  const m = migrateSidecar(old);
  assert.equal(m.hero, 'Deadpool');
  assert.deepEqual(m.tags, ['hero:Deadpool', '2k', 'double']);
  assert.ok(m.events.every((e) => e.myHero === 'Deadpool'));
  const noisy = migrateSidecar(sidecar({ hero: 'A            DEADPOOL', tags: ['hero:A            DEADPOOL'] }));
  assert.equal(noisy.heroGuess, 'Deadpool');
  assert.equal(noisy.hero, undefined);
  assert.deepEqual(noisy.tags, []);
  // A hero-less clip takes the hero its events agree on; with none it stays unknown.
  assert.equal(migrateSidecar(sidecar({ events: [kill(2000, { myHero: 'MAGIK' })] })).hero, 'Magik');
  assert.equal(migrateSidecar(sidecar({ events: [kill(2000)] })).hero, undefined);
});

test('new sidecars are written with the canonical hero and the same tag', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clean-hero-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'a.mp4');
  const { score, tags, scoreBreakdown, ...data } = sidecar({ videoFile: file, hero: 'MAGIK', events: [kill(2000)] });
  void score; void tags; void scoreBreakdown;
  const written = writeSidecar(data);
  assert.equal(written.hero, 'Magik');
  assert.ok(written.tags.includes('hero:Magik'));
  assert.ok(fs.existsSync(sidecarPath(file)));
  // ...and an old one on disk is cleaned by the listing.
  fs.writeFileSync(path.join(dir, 'b.json'), JSON.stringify(sidecar({ videoFile: path.join(dir, 'b.mp4'), hero: 'DEADPOOL', tags: ['hero:DEADPOOL'], createdAt: 5 })));
  const listed = listClips(dir);
  assert.deepEqual(listed.map((c) => c.hero).sort(), ['Deadpool', 'Magik']);
});

// ---------- 5. noisy victims and repeated kills ----------

test('bot victim names snap to hero-difficulty; human names are left alone', () => {
  assert.equal(cleanVictimName('ilk DEADPQOOL-Easy'), 'DEADPOOL-Easy');
  assert.equal(cleanVictimName('DEADPOOL-Exsy HREM!'), 'DEADPOOL-Easy');
  assert.equal(cleanVictimName('SFMISTER FANTASTIC-Easy'), 'MISTER FANTASTIC-Easy');
  assert.equal(cleanVictimName('ANGELA-Normal'), 'ANGELA-Normal');
  assert.equal(cleanVictimName('  Mouse Quill '), 'Mouse Quill');
  assert.equal(cleanVictimName('Gale.x'), 'Gale.x');
  assert.equal(cleanVictimName('Nox._.'), 'Nox._.');
  assert.equal(cleanVictimName('~~ Zephyr77 !'), 'Zephyr77');
  assert.equal(cleanVictimName('???'), undefined);
});

test('one KO reported twice is one kill, a respawned victim is two', () => {
  // same victim read slightly differently within seconds -> duplicate
  const twice = dedupeKills([kill(1000, { victim: 'DEADPOOL-Easy' }), kill(2500, { victim: 'DEADPOOL-Easy' }), kill(3000, { victim: 'THOR-Easy' })]);
  assert.deepEqual(twice.map((e) => e.victim), ['DEADPOOL-Easy', 'THOR-Easy']);
  const misread = dedupeKills([kill(1000, { victim: 'Zephyr77' }), kill(2000, { victim: 'ZephyrT7' })]);
  assert.equal(misread.length, 1);
  // after the respawn time the same player can die again
  assert.equal(dedupeKills([kill(1000, { victim: 'Zephyr77' }), kill(14000, { victim: 'Zephyr77' })]).length, 2);
  // two victim-less reports at the same timestamp are one report; later they are two kills
  assert.equal(dedupeKills([kill(1000), kill(1000)]).length, 1);
  assert.equal(dedupeKills([kill(1000), kill(1000)], false).length, 2); // not applied when reading stored clips
  assert.equal(dedupeKills([kill(1000), kill(1150)]).length, 2); // 0.15 s apart could be a real multi-hit
  assert.equal(dedupeKills([kill(1000), kill(2100)]).length, 2);
  // deaths and assists are never dropped
  const mixed: ClipEvent[] = [kill(1000), { type: 'death', at: 1010 }, { type: 'assist', at: 1010 }];
  assert.equal(dedupeKills(mixed).length, 3);
});

test('migrating a clip with a duplicate kill fixes the kill count tags', () => {
  const m = migrateSidecar(sidecar({ hero: 'Rogue', tags: ['hero:Rogue', '2k', 'double'], events: [kill(1000, { victim: 'Zephyr77' }), kill(1800, { victim: 'Zephyr77' })] }));
  assert.equal(m.events.length, 1);
  assert.deepEqual(m.tags, ['hero:Rogue', '1k']);
});

// ---------- 6. ultrawide ----------

test('HUD regions are anchored to the screen edges at 21:9 and scale with the height only', () => {
  const wide = layoutFor(2584, 1080);
  const hd = layoutFor(1920, 1080);
  // identical detector input size: the mosaic does not depend on the width
  assert.equal(wide.mosaicW, hd.mosaicW);
  assert.equal(wide.mosaicH, hd.mosaicH);
  // the kill feed hugs the right edge and the portrait the left edge on both
  for (const [l, w] of [[wide, 2584], [hd, 1920]] as const) {
    const feed = region(l, 'feed');
    assert.ok(feed.srcX + feed.srcW <= w && feed.srcX + feed.srcW >= w - 20 * 0.75 - 2, `feed right edge at ${w}`);
    const portrait = region(l, 'portrait');
    assert.ok(portrait.srcX >= 60 && portrait.srcX <= 64, 'portrait left edge');
    // the crosshair-centred regions are centred on the screen
    const ko = region(l, 'ko');
    assert.ok(Math.abs(ko.srcX - (w / 2 + 200 * 0.75)) <= 2);
  }
  // feed width in screen pixels is the same on both: 760 units at 0.75 px per unit
  assert.equal(region(wide, 'feed').srcW, region(hd, 'feed').srcW);
});

// ---------- 4. back-to-back clips keep their pre-roll ----------

const fixture = fs.readFileSync(path.join(__dirname, '../../test/fixtures/gop10.mpegts'));
const ffmpeg = process.env.FFMPEG || 'ffmpeg';
let hasFfmpeg = true;
try { execFileSync(ffmpeg, ['-version'], { stdio: 'ignore', windowsHide: true }); } catch { hasFfmpeg = false; }

async function recorder(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rivals-b2b-'));
  const events = new EventEmitter();
  const child = Object.assign(events, { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
    exitCode: null as number | null, kill() { this.exitCode = 0; setImmediate(() => events.emit('close', 0)); return true; } });
  const rec = new LocalRecorder(() => undefined, {
    ffmpeg: async () => ffmpeg,
    probe: async () => ({ ok: true, width: 640, height: 360, encoder: { id: 'mf', gpuFrames: false }, adapters: [], tried: [] }),
    audioHelperPath: () => undefined,
    spawnVideo: () => { queueMicrotask(() => child.stdout.write(fixture)); return child as unknown as ChildProcessWithoutNullStreams; },
  });
  t.after(async () => { await rec.stop(); fs.rmSync(root, { recursive: true, force: true }); });
  await rec.start({ ...DEFAULT_SETTINGS, recordMic: false }, {}, root);
  return rec;
}

test('a clip that starts right after another still gets its full pre-roll', { skip: !hasFfmpeg }, async t => {
  const rec = await recorder(t);
  const saved: Record<string, SavedVideo> = {};
  await rec.startClip('first', 3000, v => { saved.first = v; });
  rec.stopClip();
  await rec.startClip('second', 3000, v => { saved.second = v; }); // the next kill, moments after the first clip ended
  rec.stopClip();
  await rec.stop();
  assert.equal(saved.first.error, undefined);
  // Before the fix the second clip was clamped to start after the first one ended: no footage at all here,
  // and in real play a 2-4 s clip with its kill at the very start.
  assert.equal(saved.second.error, undefined);
  assert.ok(saved.second.duration >= 3000, `second clip is ${saved.second.duration} ms`);
});

test('independent counters survive cleanup and a verified report wins over its unverified duplicate', () => {
  const anonymous = [kill(1000, { total: 1 }), kill(1000, { total: 2 })];
  assert.deepEqual(dedupeKills(anonymous), anonymous);
  const plain = kill(1000, { victim: 'Rival01' });
  const proof = kill(1300, { victim: 'Rival01', finalHit: { source: 'local-hud-kill-feed', rowId: 17, victim: 'Rival01' } });
  assert.deepEqual(dedupeKills([plain, proof, { ...proof, at: 1500 }]), [proof]);
  const other = kill(1500, { victim: 'Rival02', finalHit: { source: 'local-hud-kill-feed', rowId: 18, victim: 'Rival02' } });
  assert.deepEqual(dedupeKills([plain, proof, other]), [proof, other]);
});

test('edits score the clean view while retaining raw evidence and unknown fields on disk', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'raw-edits-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'edit.mp4');
  const events = [kill(1000, { victim: 'Player01', myHero: 'Unlisted Hero' }), kill(1500, { victim: 'Player02' })];
  const raw = { ...sidecar({ videoFile: file, hero: 'Unlisted Hero', events, tags: ['double', 'custom'] }), future: [1, 2] };
  fs.writeFileSync(sidecarPath(file), JSON.stringify(raw));
  const disk = () => JSON.parse(fs.readFileSync(sidecarPath(file), 'utf8'));
  for (const patch of [{ rating: 5 }, { useMic: true }, { endedMatch: 'Victory' as const },
    { ai: { tags: ['style'], summary: 'Synthetic', hype: 6, provider: 'codex' as const, at: 1 } }]) {
    const view = updateSidecar(file, patch)!;
    const saved = disk();
    assert.deepEqual(saved.events, events);
    assert.equal(saved.hero, raw.hero);
    assert.deepEqual(saved.future, raw.future);
    assert.equal(view.events.length, 1);
    assert.equal(view.score, scoreClip(view).score);
    assert.equal(saved.score, view.score);
    assert.ok(view.tags.includes('custom'));
    assert.ok(!view.tags.includes('double'));
  }
  updateSidecar(file, { hero: 'Magik' });
  assert.equal(disk().hero, 'Magik');
  assert.deepEqual(disk().events, events);
  updateSidecar(file, { events: events.slice(0, 1) });
  assert.deepEqual(disk().events, events.slice(0, 1));
});

test('migrating a duplicate clutch double recalculates all derived values without changing the original', () => {
  const events = [1000, 1800].map(at => kill(at, { victim: 'SameFoe', teammatesAlive: 1 }));
  const original = sidecar({ events });
  const { score, tags, breakdown } = scoreClip(original);
  const raw = { ...original, score, scoreBreakdown: breakdown, tags: [...tags, '3k', 'triple', 'custom'] };
  const view = migrateSidecar(raw);
  assert.equal(raw.score, 75);
  assert.equal(raw.events.length, 2);
  assert.equal(view.score, 15);
  assert.deepEqual(view.scoreBreakdown, scoreClip(view).breakdown);
  assert.deepEqual(view.tags.sort(), ['1k', 'custom']);
});

test('a stalled replay cannot save a GOP from before the requested window', async t => {
  const now = t.mock.method(Date, 'now', () => 10_000);
  const rec = await recorder(t);
  now.mock.mockImplementation(() => 20_000);
  let saved: SavedVideo | undefined;
  await rec.startClip('stalled', 3000, v => { saved = v; });
  rec.stopClip();
  await rec.stop();
  assert.match(String(saved?.error), /No video/);
  assert.equal(saved?.filePath, undefined);
});
