import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setLocalMatchReference } from '../src/main/local-match';
import { normalizeMatchReference, readLocalMatch } from '../src/shared/local-match';
import { Library } from '../src/main/library';
import { sidecarPath } from '../src/main/clip-store';
import type { ClipSidecar } from '../src/shared/types';

function fixture(dir: string, id = 'clip'): ClipSidecar {
  const c: ClipSidecar = {
    version: 1, id, videoFile: path.join(dir, id + '.mp4'), createdAt: 1, startTimeEpoch: 1,
    durationMs: 1000, trigger: 'manual', match: { matchId: 'raw-unverified-id', map: 'Tokyo' },
    events: [], ultUsedBeforeKills: false, video: { width: 320, height: 180, fps: 30 },
    audioTracks: [{ index: 0, label: 'game' }], useMic: false,
    // Deliberately inconsistent legacy score: a metadata edit must not silently rescore it.
    score: 987, tags: ['legacy'], scoreBreakdown: {}, rating: 4,
    ai: { summary: 'Saved summary', tags: [], hype: 3, provider: 'codex', at: 1 },
  };
  fs.writeFileSync(c.videoFile, 'synthetic media fixture');
  fs.writeFileSync(sidecarPath(c.videoFile), JSON.stringify(c));
  return c;
}

test('local references validate bounded text and never accept stronger claimed provenance', () => {
  assert.equal(normalizeMatchReference('  Friday Match 3  '), 'Friday Match 3');
  assert.equal(normalizeMatchReference('   '), '');
  for (const bad of [null, {}, 12, 'a'.repeat(121), 'bad\nreference', 'bad\u0000reference']) {
    assert.throws(() => normalizeMatchReference(bad));
  }
  const valid = { reference: 'Friday', source: 'user', assignedAt: 1 };
  assert.deepEqual(readLocalMatch(valid), valid);
  for (const bad of [null, [], { ...valid, source: 'confirmed' }, { ...valid, source: 'probabilistic' },
    { ...valid, reference: '' }, { ...valid, reference: ' Friday ' }, { ...valid, assignedAt: NaN },
    { ...valid, assignedAt: -1 }, { ...valid, assignedAt: '1' }]) assert.equal(readLocalMatch(bad), undefined);
});

test('assign, reopen, replace and remove references without altering captured evidence or media', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'local-match-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const original = fixture(dir);
  const first = setLocalMatchReference(original.videoFile, dir, ' Friday ');
  assert.equal(first.localMatch?.reference, 'Friday');
  assert.equal(first.localMatch?.source, 'user');
  assert.ok(first.localMatch!.assignedAt >= 1);
  const { localMatch, ...untouched } = first;
  assert.deepEqual(untouched, original);
  const lib = new Library(() => dir);
  assert.equal(lib.query({ localMatchReference: 'Friday' }).total, 1);
  assert.deepEqual(lib.facets().localMatches, [{ value: 'Friday', count: 1 }]);
  const second = setLocalMatchReference(original.videoFile, dir, 'Saturday');
  assert.equal(second.localMatch?.reference, 'Saturday');
  assert.equal(new Library(() => dir).query({ localMatchReference: 'Friday' }).total, 0);
  assert.deepEqual(setLocalMatchReference(original.videoFile, dir, ''), original);
  assert.deepEqual(JSON.parse(fs.readFileSync(sidecarPath(original.videoFile), 'utf8')), original);
  assert.equal(fs.readFileSync(original.videoFile, 'utf8'), 'synthetic media fixture');
});

test('invalid updates and paths preserve saved metadata, including missing or mismatched clips', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'local-match-paths-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const c = fixture(dir), file = sidecarPath(c.videoFile), before = fs.readFileSync(file, 'utf8');
  for (const bad of [undefined, { reference: 'made-up', source: 'confirmed' }, 'x'.repeat(121)]) {
    assert.throws(() => setLocalMatchReference(c.videoFile, dir, bad));
    assert.equal(fs.readFileSync(file, 'utf8'), before);
  }
  for (const bad of [42, path.join(dir, '..', 'outside.mp4'), file]) {
    assert.throws(() => setLocalMatchReference(bad, dir, 'Friday'));
  }
  assert.throws(() => setLocalMatchReference(path.join(dir, 'missing.mp4'), dir, 'Friday'));
  fs.writeFileSync(file, JSON.stringify({ ...c, videoFile: path.join(dir, 'other.mp4') }));
  const mismatched = fs.readFileSync(file, 'utf8');
  assert.throws(() => setLocalMatchReference(c.videoFile, dir, 'Friday'));
  assert.equal(fs.readFileSync(file, 'utf8'), mismatched);
});

test('exact local grouping spans pages without mixing case, raw game IDs or invalid associations', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'local-match-index-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (let i = 0; i < 27; i++) {
    const c = fixture(dir, String(i));
    if (i < 25) setLocalMatchReference(c.videoFile, dir, 'Friday');
    else if (i === 25) setLocalMatchReference(c.videoFile, dir, 'friday');
    else fs.writeFileSync(sidecarPath(c.videoFile), JSON.stringify({ ...c,
      match: { matchId: 'Friday' }, localMatch: { reference: 'Friday', source: 'confirmed', assignedAt: 1 } }));
  }
  const lib = new Library(() => dir);
  assert.equal(lib.query({ localMatchReference: 'Friday', limit: 24 }).items.length, 24);
  const last = lib.query({ localMatchReference: 'Friday', limit: 24, offset: 24 });
  assert.equal(last.total, 25);
  assert.equal(last.libraryTotal, 27);
  assert.equal(last.items.length, 1);
  assert.equal(lib.query({ localMatchReference: 'friday' }).total, 1);
  assert.equal(lib.query({ text: 'Friday' }).total, 26, 'text search can be forgiving without merging exact groups');
  assert.equal(lib.query().items.find(c => c.id === '26')?.localMatch, undefined);
  assert.equal(lib.query().total, 27, 'invalid optional reference must not hide the clip');
  assert.equal(lib.query({ localMatchReference: null } as any).total, 27, 'nullable IPC filters behave like an absent filter');
  assert.equal(lib.facets().localMatches.reduce((n, f) => n + f.count, 0), 26);
});
