import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setClipDetails, setClipFavorite } from '../src/main/clip-details';
import { setLocalMatchReference } from '../src/main/local-match';
import { normalizeDescription, normalizeTitle, readUserDetails, readFavoritedAt } from '../src/shared/clip-details';
import { Library } from '../src/main/library';
import { sidecarPath, updateSidecar } from '../src/main/clip-store';
import type { ClipSidecar } from '../src/shared/types';

function fixture(dir: string, id = 'clip', extra: Record<string, unknown> = {}): ClipSidecar {
  const c = {
    version: 1, id, videoFile: path.join(dir, id + '.mp4'), createdAt: 1, startTimeEpoch: 1,
    durationMs: 1000, trigger: 'manual', match: { matchId: 'raw-unverified-id', map: 'Tokyo' }, hero: 'Magik',
    events: [], ultUsedBeforeKills: false, video: { width: 320, height: 180, fps: 30 },
    audioTracks: [{ index: 0, label: 'game' }], useMic: false,
    // Deliberately inconsistent legacy score: a metadata edit must not silently rescore it.
    score: 987, tags: ['legacy'], scoreBreakdown: {}, rating: 4,
    ai: { summary: 'Saved summary', tags: [], hype: 3, provider: 'codex', at: 1 },
    futureField: { keep: ['me'] }, ...extra,
  } as unknown as ClipSidecar;
  fs.writeFileSync(c.videoFile, 'synthetic media fixture');
  fs.writeFileSync(sidecarPath(c.videoFile), JSON.stringify(c));
  return c;
}
const tmp = (t: { after: (f: () => void) => void }) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clip-details-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const disk = (c: ClipSidecar) => JSON.parse(fs.readFileSync(sidecarPath(c.videoFile), 'utf8'));

test('title and description validation is bounded, trims and normalizes line breaks', () => {
  assert.equal(normalizeTitle('  Clutch  '), 'Clutch');
  assert.equal(normalizeTitle('   '), '');
  assert.equal(normalizeDescription('  a\r\nb\rc\td  '), 'a\nb\nc\td');
  assert.equal(normalizeTitle('t'.repeat(100)).length, 100);
  for (const bad of [null, 5, {}, 't'.repeat(101), 'a\nb', 'a\u0000b']) assert.throws(() => normalizeTitle(bad));
  for (const bad of [null, 5, 'd'.repeat(1001), 'a\u0000b', 'a\u001bb']) assert.throws(() => normalizeDescription(bad));
  assert.equal(readUserDetails({ title: ' x ', updatedAt: 1 }), undefined);
  assert.deepEqual(readUserDetails({ title: 'x', description: 'bad\u0000', updatedAt: 1 }), { title: 'x', updatedAt: 1 });
  assert.equal(readUserDetails({ title: 'x', updatedAt: -1 }), undefined);
  assert.equal(readUserDetails([]), undefined);
  assert.equal(readFavoritedAt('1'), undefined);
  assert.equal(readFavoritedAt(5), 5);
});

test('edit, reopen, search, clear and favorite without altering evidence, unknown fields or media', t => {
  const dir = tmp(t);
  const original = fixture(dir);
  const bytes = fs.readFileSync(original.videoFile);
  const saved = setClipDetails(original.videoFile, dir, ' Four hit <b>clutch</b> ', 'Line one\r\nline two');
  assert.equal(saved.userDetails?.title, 'Four hit <b>clutch</b>');
  assert.equal(saved.userDetails?.description, 'Line one\nline two');
  const { userDetails, ...untouched } = disk(original);
  assert.deepEqual(untouched, original);
  assert.deepEqual(disk(original).futureField, { keep: ['me'] });
  const fav = setClipFavorite(original.videoFile, dir, true);
  const stamp = fav.favoritedAt!;
  assert.ok(stamp > 0);
  // Idempotent: re-favoriting keeps the original timestamp.
  assert.equal(setClipFavorite(original.videoFile, dir, true).favoritedAt, stamp);

  const lib = new Library(() => dir);
  assert.equal(lib.query({ text: 'clutch' }).total, 1);
  assert.equal(lib.query({ text: 'two' }).total, 1);
  assert.equal(lib.query({ text: 'absent' }).total, 0);
  assert.equal(lib.query({ favoritesOnly: true }).total, 1);
  assert.equal(lib.facets().favorites, 1);
  // Same score/tags as the capture: nothing was rescored.
  const item = lib.query({}).items[0];
  assert.equal(item.score, 987); assert.deepEqual(item.tags, ['legacy']);

  setClipDetails(original.videoFile, dir, '', '');
  assert.equal(disk(original).userDetails, undefined);
  assert.equal(disk(original).favoritedAt, stamp, 'clearing text keeps the favorite');
  setClipFavorite(original.videoFile, dir, false);
  const { favoritedAt, ...rest } = fav;
  assert.deepEqual(disk(original), { ...original });
  assert.equal(new Library(() => dir).query({ favoritesOnly: true }).total, 0);
  assert.deepEqual(fs.readFileSync(original.videoFile), bytes);
  assert.ok(rest);
});

test('old sidecars and invalid optional fields stay visible and are not rewritten by reading', t => {
  const dir = tmp(t);
  const old = fixture(dir, 'old');
  const bad = fixture(dir, 'bad', { userDetails: { title: '  padded  ', updatedAt: 1 }, favoritedAt: 'yes' });
  const before = fs.readFileSync(sidecarPath(bad.videoFile), 'utf8');
  const lib = new Library(() => dir);
  const all = lib.query({}).items;
  assert.equal(all.length, 2);
  assert.equal(all.find((c) => c.id === 'bad')!.userDetails, undefined);
  assert.equal(all.find((c) => c.id === 'bad')!.favoritedAt, undefined);
  assert.equal(lib.query({ favoritesOnly: true }).total, 0);
  assert.equal(lib.facets().favorites, 0);
  assert.equal(fs.readFileSync(sidecarPath(bad.videoFile), 'utf8'), before);
  assert.deepEqual(disk(old), old);
});

test('rejections leave bytes untouched; atomic write failure keeps the old sidecar', t => {
  const dir = tmp(t);
  const c = fixture(dir);
  const file = sidecarPath(c.videoFile);
  const before = fs.readFileSync(file);
  assert.throws(() => setClipDetails(c.videoFile, dir, 'x'.repeat(101), ''));
  assert.throws(() => setClipDetails(c.videoFile, dir, 'ok', 'x'.repeat(1001)));
  assert.throws(() => setClipFavorite(c.videoFile, dir, 'true'));
  assert.throws(() => setClipDetails(path.join(dir, '..', 'escape.mp4'), dir, 'ok', ''));
  assert.throws(() => setClipDetails(path.join(dir, 'missing.mp4'), dir, 'ok', ''));
  assert.deepEqual(fs.readFileSync(file), before);
  // Make the atomic rename fail by putting a directory where the sidecar's temp/target would go.
  fs.rmSync(file);
  fs.mkdirSync(file);
  assert.throws(() => setClipDetails(c.videoFile, dir, 'ok', ''));
  fs.rmSync(file, { recursive: true });
  fs.writeFileSync(file, before);
  assert.equal(setClipDetails(c.videoFile, dir, 'ok', '').userDetails?.title, 'ok');
  // Mismatched identity is refused.
  const other = fixture(dir, 'other');
  fs.writeFileSync(sidecarPath(other.videoFile), JSON.stringify({ ...other, videoFile: path.join(dir, 'else.mp4') }));
  assert.throws(() => setClipFavorite(other.videoFile, dir, true));
  assert.deepEqual(fs.readdirSync(dir).filter((f) => f.includes('.tmp')), []);
});

test('interleaved edits of different fields and failed-then-retried saves preserve each other', t => {
  const dir = tmp(t);
  const c = fixture(dir);
  setLocalMatchReference(c.videoFile, dir, 'Friday');
  setClipFavorite(c.videoFile, dir, true);
  updateSidecar(c.videoFile, { rating: 2 });        // another writer (rating) between our edits
  setClipDetails(c.videoFile, dir, 'Title', 'Desc');
  updateSidecar(c.videoFile, { useMic: true });
  assert.throws(() => setClipDetails(c.videoFile, dir, 'x'.repeat(200), ''));   // failed save changes nothing
  setClipDetails(c.videoFile, dir, 'Title 2', 'Desc');                           // retry succeeds
  setClipFavorite(c.videoFile, dir, false);
  const d = disk(c);
  assert.equal(d.localMatch.reference, 'Friday');
  assert.equal(d.rating, 2);
  assert.equal(d.useMic, true);
  assert.equal(d.userDetails.title, 'Title 2');
  assert.equal(d.favoritedAt, undefined);
  assert.deepEqual(d.futureField, { keep: ['me'] });
});

test('combined search, favorites filter, match filter and paging use the same filtered snapshot', t => {
  const dir = tmp(t);
  for (let i = 0; i < 5; i++) {
    const c = fixture(dir, `c${i}`, { createdAt: 10 + i });
    if (i % 2 === 0) setClipFavorite(c.videoFile, dir, true);
    if (i < 3) setClipDetails(c.videoFile, dir, `Match point ${i}`, '');
  }
  const lib = new Library(() => dir);
  const r = lib.query({ text: 'match point', favoritesOnly: true, limit: 1, offset: 1 });
  assert.equal(r.total, 2); assert.equal(r.items.length, 1); assert.equal(r.libraryTotal, 5);
  assert.equal(lib.query({ favoritesOnly: false }).total, 5);
  assert.equal(lib.facets().favorites, 3);
});
